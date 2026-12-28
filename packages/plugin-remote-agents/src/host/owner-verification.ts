/**
 * Plugin-owned loopback WebAuthn owner verification.
 *
 * The Host serves one fixed localhost origin, verifies registration and
 * assertion data itself, stores only credential public keys and turns an
 * assertion into a self-contained OwnerProof whose signature can be verified
 * deterministically by any voter. No private key enters the Host process.
 */
import {
  createHash,
  createPublicKey,
  type JsonWebKey as NodeJsonWebKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  canonicalOwnerProofMessage,
  type OwnerAuthorityConfig,
  type OwnerDeviceRecord,
  type OwnerDeviceRegistration,
  type OwnerProof,
  type OwnerProofBinding,
  type OwnerProofVerifier,
} from '@dsh-studio/mesh-core'

export const DEFAULT_OWNER_ORIGIN = 'http://localhost:47823'
export const DEFAULT_OWNER_RP_ID = 'localhost'
const DEFAULT_REQUEST_TTL_MS = 120_000
const MAX_BODY_BYTES = 256 * 1024
const MAX_SIGNATURE_BYTES = 128 * 1024

export type OwnerVerificationErrorCode =
  | 'owner-ui-unavailable'
  | 'busy-port'
  | 'origin-mismatch'
  | 'invalid-request'
  | 'invalid-registration'
  | 'invalid-assertion'
  | 'unsupported-authenticator'
  | 'user-verification-required'
  | 'cancelled'
  | 'missing-browser'
  | 'timed-out'
  | 'not-started'

export class OwnerVerificationError extends Error {
  override readonly name = 'OwnerVerificationError'

  constructor(
    readonly code: OwnerVerificationErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface OwnerVerificationStatus {
  readonly state: 'stopped' | 'running' | 'unavailable'
  readonly origin: string
  readonly rpId: string
  readonly url?: string
  readonly error?: { readonly code: string; readonly message: string }
}

export interface OwnerVerificationHandle {
  readonly requestId: string
  readonly url: string
  readonly expiresAt: number
}

export interface OwnerVerificationContext {
  readonly title: string
  readonly detail?: string
  readonly action?: string
  readonly targetNode?: string
  readonly sessionId?: string
  readonly interactionId?: string
  readonly requestId?: string
  readonly question?: string
  readonly answer?: string
}

export interface OwnerAssertionRequest {
  readonly device: Pick<OwnerDeviceRecord, 'credentialId' | 'publicKey' | 'rpId' | 'origin'>
  readonly binding: OwnerProofBinding
  readonly ttlMs?: number
  readonly context?: OwnerVerificationContext
}

export type OwnerVerificationRequestState = 'pending' | 'completed' | 'failed'

export interface OwnerVerificationRequestView {
  readonly requestId: string
  readonly kind: 'registration' | 'assertion'
  readonly state: OwnerVerificationRequestState
  readonly expiresAt: number
  readonly registration?: OwnerDeviceRegistration
  readonly proof?: OwnerProof
  readonly error?: { readonly code: string; readonly message: string }
}

interface StoredKey {
  readonly version: 1
  readonly jwk: NodeJsonWebKey
  readonly algorithm: number
}

interface PendingBase {
  readonly requestId: string
  readonly kind: 'registration' | 'assertion'
  readonly challenge: string
  readonly expiresAt: number
  state: OwnerVerificationRequestState
  error?: { readonly code: string; readonly message: string }
}

interface PendingRegistration extends PendingBase {
  readonly kind: 'registration'
  readonly userId: string
  readonly label?: string
  registration?: OwnerDeviceRegistration
}

interface PendingAssertion extends PendingBase {
  readonly kind: 'assertion'
  readonly unsigned: OwnerProof
  readonly devicePublicKey: string
  readonly context?: OwnerVerificationContext
  proof?: OwnerProof
}

type PendingRequest = PendingRegistration | PendingAssertion

interface CredentialResponse {
  readonly id?: unknown
  readonly rawId?: unknown
  readonly type?: unknown
  readonly response?: {
    readonly clientDataJSON?: unknown
    readonly attestationObject?: unknown
    readonly authenticatorData?: unknown
    readonly signature?: unknown
  }
}

function base64url(buffer: Uint8Array): string {
  return Buffer.from(buffer).toString('base64url')
}

function fromBase64url(value: unknown, field: string, maxBytes = MAX_BODY_BYTES): Buffer {
  if (typeof value !== 'string' || value.length === 0 || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new OwnerVerificationError('invalid-request', `${field} must be base64url`)
  }
  if (value.length > Math.ceil((maxBytes * 4) / 3) + 4) {
    throw new OwnerVerificationError('invalid-request', `${field} is too large`)
  }
  return Buffer.from(value, 'base64url')
}

function sha256(value: string | Uint8Array): Buffer {
  return createHash('sha256').update(value).digest()
}

function originOf(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new OwnerVerificationError('origin-mismatch', 'owner origin is not a valid URL')
  }
  if (url.origin !== value.replace(/\/$/u, '')) {
    throw new OwnerVerificationError('origin-mismatch', 'owner origin must be an exact origin')
  }
  if (url.protocol !== 'http:') {
    throw new OwnerVerificationError('origin-mismatch', 'owner loopback origin must use http')
  }
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') {
    throw new OwnerVerificationError('origin-mismatch', 'owner origin must be loopback')
  }
  return url
}

/** Validate the configured fixed loopback origin and RP ID pairing. */
export function resolveOwnerOrigin(
  origin: string | undefined,
  rpId: string | undefined,
): { readonly origin: string; readonly rpId: string } {
  const value = origin ?? DEFAULT_OWNER_ORIGIN
  const url = originOf(value)
  const resolvedRpId = rpId ?? url.hostname
  if (resolvedRpId !== url.hostname) {
    throw new OwnerVerificationError(
      'origin-mismatch',
      'owner RP ID must match the fixed loopback origin host',
    )
  }
  return { origin: url.origin, rpId: resolvedRpId }
}

// Minimal definite-length CBOR decoder for WebAuthn attestation and COSE keys.
interface CborResult {
  readonly value: unknown
  readonly offset: number
}

function readLength(
  buffer: Buffer,
  offset: number,
  additional: number,
): { length: number; offset: number } {
  if (additional < 24) return { length: additional, offset }
  const bytes = additional === 24 ? 1 : additional === 25 ? 2 : additional === 26 ? 4 : 8
  if (offset + bytes > buffer.length)
    throw new OwnerVerificationError('invalid-request', 'truncated CBOR')
  if (bytes === 8) {
    const value = buffer.readBigUInt64BE(offset)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new OwnerVerificationError('invalid-request', 'CBOR length is too large')
    }
    return { length: Number(value), offset: offset + 8 }
  }
  const length =
    bytes === 1
      ? buffer.readUInt8(offset)
      : bytes === 2
        ? buffer.readUInt16BE(offset)
        : buffer.readUInt32BE(offset)
  return { length, offset: offset + bytes }
}

function decodeCbor(buffer: Buffer, start = 0, depth = 0): CborResult {
  if (depth > 32) throw new OwnerVerificationError('invalid-request', 'CBOR nesting is too deep')
  if (start >= buffer.length) throw new OwnerVerificationError('invalid-request', 'truncated CBOR')
  const initial = buffer[start]
  if (initial === undefined) throw new OwnerVerificationError('invalid-request', 'truncated CBOR')
  const major = initial >> 5
  const additional = initial & 0x1f
  let offset = start + 1
  if (major === 7) {
    if (additional === 20) return { value: false, offset }
    if (additional === 21) return { value: true, offset }
    if (additional === 22 || additional === 23) return { value: null, offset }
    if (additional === 25) return { value: buffer.readFloatBE(offset), offset: offset + 2 }
    if (additional === 26) return { value: buffer.readFloatBE(offset), offset: offset + 4 }
    if (additional === 27) return { value: buffer.readDoubleBE(offset), offset: offset + 8 }
    throw new OwnerVerificationError('invalid-request', 'unsupported CBOR simple value')
  }
  const length = readLength(buffer, offset, additional)
  offset = length.offset
  if (major === 0) return { value: length.length, offset }
  if (major === 1) return { value: -1 - length.length, offset }
  if (major === 2) {
    if (offset + length.length > buffer.length) {
      throw new OwnerVerificationError('invalid-request', 'truncated CBOR byte string')
    }
    return {
      value: buffer.subarray(offset, offset + length.length),
      offset: offset + length.length,
    }
  }
  if (major === 3) {
    if (offset + length.length > buffer.length) {
      throw new OwnerVerificationError('invalid-request', 'truncated CBOR text string')
    }
    return {
      value: buffer.subarray(offset, offset + length.length).toString('utf8'),
      offset: offset + length.length,
    }
  }
  if (major === 4) {
    const items: unknown[] = []
    for (let index = 0; index < length.length; index += 1) {
      const item = decodeCbor(buffer, offset, depth + 1)
      items.push(item.value)
      offset = item.offset
    }
    return { value: items, offset }
  }
  if (major === 5) {
    const entries = new Map<unknown, unknown>()
    for (let index = 0; index < length.length; index += 1) {
      const key = decodeCbor(buffer, offset, depth + 1)
      const item = decodeCbor(buffer, key.offset, depth + 1)
      entries.set(key.value, item.value)
      offset = item.offset
    }
    return { value: entries, offset }
  }
  if (major === 6) {
    return decodeCbor(buffer, offset, depth + 1)
  }
  throw new OwnerVerificationError('invalid-request', 'unsupported CBOR major type')
}

function mapOf(value: unknown, field: string): Map<unknown, unknown> {
  if (!(value instanceof Map)) {
    throw new OwnerVerificationError('invalid-request', `${field} must be a CBOR map`)
  }
  return value
}

function textField(map: Map<unknown, unknown>, key: string): string {
  const value = map.get(key)
  if (typeof value !== 'string') {
    throw new OwnerVerificationError('invalid-request', `${key} must be text`)
  }
  return value
}

function bytesField(map: Map<unknown, unknown>, key: unknown): Buffer {
  const value = map.get(key)
  if (!(value instanceof Buffer)) {
    throw new OwnerVerificationError('invalid-request', 'COSE key field must be bytes')
  }
  return value
}

function coseKeyToStored(value: unknown): StoredKey {
  const map = mapOf(value, 'credentialPublicKey')
  const kty = map.get(1)
  const algorithm = map.get(3)
  if (typeof kty !== 'number' || typeof algorithm !== 'number') {
    throw new OwnerVerificationError('invalid-request', 'COSE key type or algorithm is missing')
  }
  if (kty === 2) {
    const crv = map.get(-1)
    const expected = crv === 1 ? -7 : crv === 2 ? -35 : crv === 3 ? -36 : undefined
    if (expected === undefined || algorithm !== expected) {
      throw new OwnerVerificationError('unsupported-authenticator', 'unsupported EC credential key')
    }
    return {
      version: 1,
      algorithm,
      jwk: {
        kty: 'EC',
        crv: crv === 1 ? 'P-256' : crv === 2 ? 'P-384' : 'P-521',
        x: base64url(bytesField(map, -2)),
        y: base64url(bytesField(map, -3)),
      },
    }
  }
  if (kty === 1) {
    if (algorithm !== -8 || map.get(-1) !== 6) {
      throw new OwnerVerificationError(
        'unsupported-authenticator',
        'unsupported OKP credential key',
      )
    }
    return {
      version: 1,
      algorithm,
      jwk: { kty: 'OKP', crv: 'Ed25519', x: base64url(bytesField(map, -2)) },
    }
  }
  if (kty === 3) {
    if (algorithm !== -257) {
      throw new OwnerVerificationError(
        'unsupported-authenticator',
        'unsupported RSA credential key',
      )
    }
    return {
      version: 1,
      algorithm,
      jwk: {
        kty: 'RSA',
        n: base64url(bytesField(map, -1)),
        e: base64url(bytesField(map, -2)),
      },
    }
  }
  throw new OwnerVerificationError('unsupported-authenticator', 'unsupported credential key type')
}

function parseStoredKey(publicKey: string): StoredKey {
  let parsed: unknown
  try {
    parsed = JSON.parse(publicKey)
  } catch {
    throw new OwnerVerificationError('invalid-registration', 'stored credential key is not JSON')
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { algorithm?: unknown }).algorithm !== 'number' ||
    typeof (parsed as { jwk?: unknown }).jwk !== 'object' ||
    (parsed as { jwk?: unknown }).jwk === null
  ) {
    throw new OwnerVerificationError('invalid-registration', 'stored credential key is invalid')
  }
  return parsed as StoredKey
}

function verifyWithStoredKey(publicKey: string, data: Buffer, signature: Buffer): boolean {
  let stored: StoredKey
  try {
    stored = parseStoredKey(publicKey)
  } catch {
    return false
  }
  try {
    const key = createPublicKey({ key: stored.jwk, format: 'jwk' })
    switch (stored.algorithm) {
      case -7:
        return verify('sha256', data, { key, dsaEncoding: 'der' }, signature)
      case -35:
        return verify('sha384', data, { key, dsaEncoding: 'der' }, signature)
      case -36:
        return verify('sha512', data, { key, dsaEncoding: 'der' }, signature)
      case -8:
        return verify(null, data, key, signature)
      case -257:
        return verify('sha256', data, key, signature)
      default:
        return false
    }
  } catch {
    return false
  }
}

interface AuthenticatorData {
  readonly rpIdHash: Buffer
  readonly flags: number
  readonly signCount: number
  readonly credentialId?: Buffer
  readonly credentialPublicKey?: unknown
}

function parseAuthenticatorData(value: Buffer): AuthenticatorData {
  if (value.length < 37) {
    throw new OwnerVerificationError('invalid-request', 'authenticator data is truncated')
  }
  const rpIdHash = value.subarray(0, 32)
  const flags = value[32]
  if (flags === undefined) throw new OwnerVerificationError('invalid-request', 'flags are missing')
  const signCount = value.readUInt32BE(33)
  if ((flags & 0x40) === 0) return { rpIdHash, flags, signCount }
  if (value.length < 55) {
    throw new OwnerVerificationError('invalid-request', 'attested credential data is truncated')
  }
  const credentialLength = value.readUInt16BE(53)
  const credentialStart = 55
  const credentialEnd = credentialStart + credentialLength
  if (credentialLength === 0 || credentialEnd > value.length) {
    throw new OwnerVerificationError('invalid-request', 'credential id is invalid')
  }
  const credentialId = value.subarray(credentialStart, credentialEnd)
  const publicKey = decodeCbor(value, credentialEnd).value
  return { rpIdHash, flags, signCount, credentialId, credentialPublicKey: publicKey }
}

interface ClientData {
  readonly type: string
  readonly challenge: string
  readonly origin: string
  readonly crossOrigin?: boolean
}

function parseClientData(
  value: Buffer,
  expectedType: string,
  expectedChallenge: string,
  origin: string,
): ClientData {
  let parsed: unknown
  try {
    parsed = JSON.parse(value.toString('utf8'))
  } catch {
    throw new OwnerVerificationError('invalid-request', 'client data is not JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new OwnerVerificationError('invalid-request', 'client data is invalid')
  }
  const data = parsed as Partial<ClientData>
  if (data.type !== expectedType) {
    throw new OwnerVerificationError('invalid-request', 'client data type does not match')
  }
  if (typeof data.challenge !== 'string' || data.challenge !== expectedChallenge) {
    throw new OwnerVerificationError('invalid-request', 'challenge does not match')
  }
  if (data.origin !== origin) {
    throw new OwnerVerificationError('origin-mismatch', 'assertion origin does not match')
  }
  if (data.crossOrigin === true) {
    throw new OwnerVerificationError('origin-mismatch', 'cross-origin assertion is refused')
  }
  return data as ClientData
}

function checkFlags(flags: number): void {
  if ((flags & 0x01) === 0) {
    throw new OwnerVerificationError('invalid-assertion', 'user presence is required')
  }
  if ((flags & 0x04) === 0) {
    throw new OwnerVerificationError('user-verification-required', 'user verification is required')
  }
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new OwnerVerificationError('invalid-request', 'request body is too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new OwnerVerificationError('invalid-request', 'request body is not JSON'))
      }
    })
    request.on('error', reject)
  })
}

function jsonResponse(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

const OWNER_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Remote agents owner verification</title>
<style>
body{margin:0;background:#151517;color:#e7e9ee;font:14px/1.5 ui-sans-serif,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}
main{width:min(520px,calc(100vw - 48px));background:#1d1e22;border:1px solid #333640;border-radius:12px;padding:24px}
h1{font-size:17px;margin:0 0 8px}p{color:#a9afbd;margin:0 0 16px}button{background:#3d6df2;color:#fff;border:0;border-radius:8px;padding:9px 14px;font:inherit;cursor:pointer}
button:disabled{opacity:.5;cursor:default}code{color:#a9c1ff}.status{margin-top:14px;color:#cfd4e0}
button:focus-visible{outline:2px solid #8ab4ff;outline-offset:2px}main:focus,.status:focus{outline:none}
.context{margin:0 0 14px;padding:10px;border:1px solid #333640;border-radius:8px;background:#17181b;color:#d7dbe5;font:12px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto}
</style></head><body><main tabindex="-1" aria-labelledby="owner-title"><h1 id="owner-title">Remote agents owner verification</h1>
<p id="copy" aria-live="polite">Checking this verification request…</p><pre id="context" class="context" aria-label="Verification details"></pre><button id="run" type="button" disabled aria-describedby="copy">Verify with this device</button>
<p class="status" id="status" role="status" aria-live="polite" tabindex="-1"></p></main>
<script>
(function(){
  const EN={title:'Remote agents owner verification',heading:'Remote agents owner verification',checking:'Checking this verification request…',details:'Verification details',verify:'Verify with this device',missing:'Missing verification request.',inactive:'This verification request is no longer active.',enroll:'Enroll this device as an owner authenticator',confirm:'Confirm this owner action',session:'Session: ',interaction:'Interaction: ',request:'Request: ',question:'Question: ',answer:'Answer: ',registrationFailed:'Registration failed',verificationFailed:'Verification failed',enrolled:'Owner device enrolled. You may close this page.',verified:'Owner action verified. Return to DeepSeek Harness.',notCompleted:'Verification was not completed.',loadFailed:'The owner verification page could not load.',unsupported:'WebAuthn is not available in this browser',waiting:'Waiting for your authenticator…'};
  const RU={title:'Подтверждение владельца Remote agents',heading:'Подтверждение владельца Remote agents',checking:'Проверка запроса подтверждения…',details:'Детали подтверждения',verify:'Подтвердить этим устройством',missing:'Запрос подтверждения отсутствует.',inactive:'Этот запрос подтверждения больше не активен.',enroll:'Зарегистрировать это устройство как аутентификатор владельца',confirm:'Подтвердить действие владельца',session:'Сессия: ',interaction:'Взаимодействие: ',request:'Запрос: ',question:'Вопрос: ',answer:'Ответ: ',registrationFailed:'Ошибка регистрации',verificationFailed:'Ошибка подтверждения',enrolled:'Устройство владельца зарегистрировано. Страницу можно закрыть.',verified:'Действие владельца подтверждено. Вернитесь в DeepSeek Harness.',notCompleted:'Подтверждение не завершено.',loadFailed:'Не удалось загрузить страницу подтверждения владельца.',unsupported:'WebAuthn недоступен в этом браузере',waiting:'Ожидание аутентификатора…'};
  const T=(typeof navigator!=='undefined'&&navigator.language&&String(navigator.language).toLowerCase().indexOf('ru')===0)?RU:EN;
  if(typeof document!=='undefined'){
    if(document.documentElement)document.documentElement.lang=T===RU?'ru':'en';
    document.title=T.title;
    const titleEl=document.getElementById('owner-title');if(titleEl)titleEl.textContent=T.heading;
    const runEl=document.getElementById('run');if(runEl)runEl.textContent=T.verify;
    const contextLabelEl=document.getElementById('context');if(contextLabelEl&&typeof contextLabelEl.setAttribute==='function')contextLabelEl.setAttribute('aria-label',T.details);
  }
  const p=new URLSearchParams(location.search);const id=p.get('request');
  const copy=document.getElementById('copy');const run=document.getElementById('run');const status=document.getElementById('status');const contextEl=document.getElementById('context');
  if(copy)copy.textContent=T.checking;
  const b64u=b=>{const bytes=new Uint8Array(b);let s='';for(const x of bytes)s+=String.fromCharCode(x);return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/g,'')};
  let options=null;
  async function load(){
    if(!id){copy.textContent=T.missing;return}
    const r=await fetch('/api/owner/request?id='+encodeURIComponent(id));const data=await r.json();
    if(!r.ok||data.state!=='pending'){copy.textContent=T.inactive;return}
    options=data.options;run.disabled=false;if(typeof run.focus==='function')run.focus();
    const context=options.context||{title:data.kind==='registration'?T.enroll:T.confirm};
    copy.textContent=context.title+(context.detail?' — '+context.detail:'')+(context.action?' ['+context.action+(context.targetNode?' on '+context.targetNode:'')+']':'');
    if(contextEl){const lines=[];if(context.sessionId)lines.push(T.session+context.sessionId);if(context.interactionId)lines.push(T.interaction+context.interactionId);if(context.requestId&&context.requestId!==context.interactionId)lines.push(T.request+context.requestId);if(context.question)lines.push(T.question+context.question);if(context.answer)lines.push(T.answer+context.answer);if(context.detail&&!context.question)lines.push(context.detail);contextEl.textContent=lines.join('\\n');}
  }
  run.onclick=async()=>{
    run.disabled=true;status.textContent=T.waiting;
    try{
      if(!navigator||!navigator.credentials||typeof navigator.credentials.create!=='function'||typeof navigator.credentials.get!=='function'){throw Object.assign(new Error(T.unsupported),{name:'NotSupportedError'})}
      const challenge=Uint8Array.from(atob(options.challenge.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
      if(options.kind==='registration'){
        const publicKey={challenge,rp:{id:options.rpId,name:'DeepSeek Harness Remote Agents'},user:{id:challenge,name:'owner',displayName:'Owner'},pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-8}],timeout:options.timeout,attestation:'none',authenticatorSelection:{userVerification:'required',residentKey:'preferred'}};
        const cred=await navigator.credentials.create({publicKey});
        const response={id:cred.id,rawId:b64u(cred.rawId),type:cred.type,response:{clientDataJSON:b64u(cred.response.clientDataJSON),attestationObject:b64u(cred.response.attestationObject)}};
        const result=await fetch('/api/owner/register?id='+encodeURIComponent(id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({response})});
        const data=await result.json();if(!result.ok)throw new Error(data.error||T.registrationFailed);status.textContent=T.enrolled;if(typeof status.focus==='function')status.focus();
      }else{
        const allowCredentials=(options.allowCredentials||[]).map(item=>{const raw=atob(String(item.id).replace(/-/g,'+').replace(/_/g,'/'));const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return {type:item.type,id:bytes}});
        const publicKey={challenge,rpId:options.rpId,allowCredentials,timeout:options.timeout,userVerification:'required'};
        const cred=await navigator.credentials.get({publicKey});
        const response={id:cred.id,rawId:b64u(cred.rawId),type:cred.type,response:{clientDataJSON:b64u(cred.response.clientDataJSON),authenticatorData:b64u(cred.response.authenticatorData),signature:b64u(cred.response.signature),userHandle:cred.response.userHandle?b64u(cred.response.userHandle):undefined}};
        const result=await fetch('/api/owner/assert?id='+encodeURIComponent(id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({response})});
        const data=await result.json();if(!result.ok)throw new Error(data.error||T.verificationFailed);status.textContent=T.verified;if(typeof status.focus==='function')status.focus();
      }
      run.hidden=true;
    }catch(error){
      const name=(error&&error.name)||'';const message=(error&&error.message)||T.notCompleted;
      const code=name==='NotSupportedError'?'unsupported-authenticator':name==='SecurityError'?'origin-mismatch':name==='AbortError'?'cancelled':name==='NotAllowedError'&&/timed? ?out/i.test(message)?'timed-out':'cancelled';
      try{await fetch('/api/owner/fail?id='+encodeURIComponent(id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code,message})})}catch(_){}
      status.textContent=message;run.disabled=false;if(typeof status.focus==='function')status.focus();
    }
  };
  load().catch(()=>{copy.textContent=T.loadFailed});
})();
</script></body></html>`

export class OwnerVerificationService implements OwnerProofVerifier {
  readonly origin: string
  readonly rpId: string
  private readonly listenHost: string
  private readonly port: number
  private readonly now: () => number
  private readonly defaultTtlMs: number
  private readonly pending = new Map<string, PendingRequest>()
  private server: Server | undefined
  private status: OwnerVerificationStatus
  private readonly cleanupTimer: ReturnType<typeof setInterval>

  constructor(options: {
    readonly origin?: string
    readonly rpId?: string
    readonly hasOwnerUi?: boolean
    readonly now?: () => number
    readonly requestTtlMs?: number
  }) {
    const resolved = resolveOwnerOrigin(options.origin, options.rpId)
    this.origin = resolved.origin
    this.rpId = resolved.rpId
    const url = new URL(this.origin)
    this.listenHost = url.hostname.replace(/^\[|\]$/gu, '')
    this.port = Number(url.port || (url.protocol === 'http:' ? 80 : 443))
    this.now = options.now ?? Date.now
    this.defaultTtlMs = options.requestTtlMs ?? DEFAULT_REQUEST_TTL_MS
    this.status = {
      state: 'stopped',
      origin: this.origin,
      rpId: this.rpId,
      url: this.origin,
      ...(options.hasOwnerUi === false
        ? { error: { code: 'owner-ui-unavailable', message: 'this PC has no owner UI' } }
        : {}),
    }
    this.cleanupTimer = setInterval(() => this.expireDue(), 1_000)
    this.cleanupTimer.unref?.()
    if (options.hasOwnerUi === false) this.status = { ...this.status, state: 'unavailable' }
  }

  /** Current loopback owner service state. */
  currentStatus(): OwnerVerificationStatus {
    this.expireDue()
    return {
      ...this.status,
      ...(this.status.error === undefined ? {} : { error: { ...this.status.error } }),
    }
  }

  async start(): Promise<OwnerVerificationStatus> {
    if (this.server !== undefined) return this.currentStatus()
    if (this.status.state === 'unavailable' && this.status.error?.code === 'owner-ui-unavailable') {
      return this.currentStatus()
    }
    const server = createServer((request, response) => {
      void this.handleHttp(request, response)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off('listening', onListening)
          reject(error)
        }
        const onListening = (): void => {
          server.off('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(this.port, this.listenHost)
      })
    } catch (error) {
      const code = (error as { code?: unknown }).code
      this.status = {
        state: 'unavailable',
        origin: this.origin,
        rpId: this.rpId,
        url: this.origin,
        error: {
          code: code === 'EADDRINUSE' ? 'busy-port' : 'owner-service-error',
          message:
            code === 'EADDRINUSE'
              ? `owner verification port ${String(this.port)} is already in use`
              : error instanceof Error
                ? error.message
                : 'owner verification service could not start',
        },
      }
      return this.currentStatus()
    }
    this.server = server
    this.status = { state: 'running', origin: this.origin, rpId: this.rpId, url: this.origin }
    return this.currentStatus()
  }

  async stop(): Promise<void> {
    clearInterval(this.cleanupTimer)
    const server = this.server
    this.server = undefined
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
    if (this.status.state !== 'unavailable') {
      this.status = { state: 'stopped', origin: this.origin, rpId: this.rpId, url: this.origin }
    }
  }

  /** Begin a human-verified WebAuthn registration ceremony. */
  beginRegistration(input: { readonly label?: string } = {}): OwnerVerificationHandle {
    this.assertRunning()
    const requestId = randomBytes(18).toString('base64url')
    const expiresAt = this.now() + this.defaultTtlMs
    const pending: PendingRegistration = {
      requestId,
      kind: 'registration',
      challenge: randomBytes(32).toString('base64url'),
      userId: randomBytes(16).toString('base64url'),
      expiresAt,
      state: 'pending',
      ...(input.label === undefined || input.label.trim() === ''
        ? {}
        : { label: input.label.trim() }),
    }
    this.pending.set(requestId, pending)
    return { requestId, url: `${this.origin}/?request=${encodeURIComponent(requestId)}`, expiresAt }
  }

  /** Begin a WebAuthn assertion that becomes an OwnerProof for this exact binding. */
  beginAssertion(input: OwnerAssertionRequest): OwnerVerificationHandle {
    this.assertRunning()
    if (
      input.device.rpId !== this.rpId ||
      input.device.origin !== this.origin ||
      input.device.credentialId.trim() === '' ||
      input.device.publicKey.trim() === ''
    ) {
      throw new OwnerVerificationError('origin-mismatch', 'owner device is bound to another origin')
    }
    parseStoredKey(input.device.publicKey)
    const ttlMs = input.ttlMs ?? this.defaultTtlMs
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new OwnerVerificationError(
        'invalid-request',
        'verification request lifetime is invalid',
      )
    }
    const requestId = randomBytes(18).toString('base64url')
    const now = this.now()
    const unsigned: OwnerProof = {
      version: 1,
      proofId: randomBytes(18).toString('base64url'),
      nonce: randomBytes(18).toString('base64url'),
      credentialId: input.device.credentialId,
      ...input.binding,
      issuedAt: now,
      expiresAt: now + ttlMs,
      userVerified: true,
      signature: 'pending',
    }
    const challenge = sha256(canonicalOwnerProofMessage(unsigned)).toString('base64url')
    const pending: PendingAssertion = {
      requestId,
      kind: 'assertion',
      challenge,
      expiresAt: unsigned.expiresAt,
      state: 'pending',
      unsigned,
      devicePublicKey: input.device.publicKey,
      ...(input.context === undefined ? {} : { context: { ...input.context } }),
    }
    this.pending.set(requestId, pending)
    return {
      requestId,
      url: `${this.origin}/?request=${encodeURIComponent(requestId)}`,
      expiresAt: unsigned.expiresAt,
    }
  }

  /** Poll the public state of one ceremony. */
  getRequest(requestId: string): OwnerVerificationRequestView | undefined {
    this.expireDue()
    const pending = this.pending.get(requestId)
    if (pending === undefined) return undefined
    return {
      requestId,
      kind: pending.kind,
      state: pending.state,
      expiresAt: pending.expiresAt,
      ...(pending.kind === 'registration' && pending.registration !== undefined
        ? { registration: { ...pending.registration } }
        : {}),
      ...(pending.kind === 'assertion' && pending.proof !== undefined
        ? { proof: { ...pending.proof } }
        : {}),
      ...(pending.error === undefined ? {} : { error: { ...pending.error } }),
    }
  }

  /** Report a browser or authenticator failure without waiting for the generic timeout. */
  failRequest(requestId: string, code: string, message?: string): OwnerVerificationRequestView {
    const pending = this.pending.get(requestId)
    if (pending === undefined) {
      throw new OwnerVerificationError('invalid-request', 'owner verification request is unknown')
    }
    if (pending.state === 'pending') {
      const allowed = new Set([
        'unsupported-authenticator',
        'cancelled',
        'timed-out',
        'missing-browser',
        'origin-mismatch',
      ])
      pending.state = 'failed'
      pending.error = {
        code: allowed.has(code) ? (code as OwnerVerificationErrorCode) : 'invalid-request',
        message:
          message === undefined || message.trim() === ''
            ? 'owner verification was not completed'
            : message,
      }
    }
    const view = this.getRequest(requestId)
    if (view === undefined) {
      throw new OwnerVerificationError('invalid-request', 'owner verification request is unknown')
    }
    return view
  }

  /** Complete a registration with the browser credential response. */
  completeRegistration(requestId: string, credential: unknown): OwnerDeviceRegistration {
    const pending = this.requirePending(requestId, 'registration')
    try {
      const registration = this.verifyRegistrationCredential(pending, credential)
      pending.registration = registration
      pending.state = 'completed'
      return { ...registration }
    } catch (error) {
      this.fail(pending, error)
      throw error
    }
  }

  /** Complete an assertion with the browser credential response. */
  completeAssertion(requestId: string, credential: unknown): OwnerProof {
    const pending = this.requirePending(requestId, 'assertion')
    try {
      const proof = this.verifyAssertionCredential(pending, credential)
      pending.proof = proof
      pending.state = 'completed'
      return { ...proof }
    } catch (error) {
      this.fail(pending, error)
      throw error
    }
  }

  /** Deterministic OwnerProofVerifier shared by every voter and worker. */
  verify(
    proof: OwnerProof,
    message: string,
    device: OwnerDeviceRecord,
    config: OwnerAuthorityConfig,
  ): boolean {
    try {
      if (
        device.rpId !== config.rpId ||
        device.origin !== config.origin ||
        proof.credentialId !== device.credentialId ||
        proof.version !== 1 ||
        proof.userVerified !== true
      ) {
        return false
      }
      if (canonicalOwnerProofMessage(proof) !== message) return false
      const composite = this.parseCompositeSignature(proof.signature)
      if (composite.credentialId !== proof.credentialId) return false
      const clientData = parseClientData(
        composite.clientDataJSON,
        'webauthn.get',
        sha256(message).toString('base64url'),
        config.origin,
      )
      if (clientData.crossOrigin === true) return false
      const auth = parseAuthenticatorData(composite.authenticatorData)
      if (!auth.rpIdHash.equals(sha256(config.rpId))) return false
      if ((auth.flags & 0x01) === 0 || (auth.flags & 0x04) === 0) return false
      return verifyWithStoredKey(
        device.publicKey,
        Buffer.concat([composite.authenticatorData, sha256(composite.clientDataJSON)]),
        composite.signature,
      )
    } catch {
      return false
    }
  }

  /** Verify that a stored registration carries a usable credential and origin. */
  verifyRegistration(registration: OwnerDeviceRegistration, config: OwnerAuthorityConfig): boolean {
    try {
      if (
        registration.userVerified !== true ||
        registration.rpId !== config.rpId ||
        registration.origin !== config.origin
      ) {
        return false
      }
      parseStoredKey(registration.publicKey)
      return true
    } catch {
      return false
    }
  }

  private verifyRegistrationCredential(
    pending: PendingRegistration,
    credential: unknown,
  ): OwnerDeviceRegistration {
    const response = this.credentialResponse(credential)
    if (response.type !== 'public-key') {
      throw new OwnerVerificationError('invalid-registration', 'credential type must be public-key')
    }
    const clientDataJSON = fromBase64url(response.response?.clientDataJSON, 'clientDataJSON')
    const attestationObject = fromBase64url(
      response.response?.attestationObject,
      'attestationObject',
    )
    parseClientData(clientDataJSON, 'webauthn.create', pending.challenge, this.origin)
    const decoded = decodeCbor(attestationObject).value
    const attestation = mapOf(decoded, 'attestationObject')
    textField(attestation, 'fmt')
    mapOf(attestation.get('attStmt'), 'attStmt')
    const authDataBytes = attestation.get('authData')
    if (!(authDataBytes instanceof Buffer)) {
      throw new OwnerVerificationError('invalid-registration', 'authData is missing')
    }
    const authData = parseAuthenticatorData(authDataBytes)
    if (!authData.rpIdHash.equals(sha256(this.rpId))) {
      throw new OwnerVerificationError('invalid-registration', 'RP ID hash does not match')
    }
    checkFlags(authData.flags)
    if (
      (authData.flags & 0x40) === 0 ||
      authData.credentialId === undefined ||
      authData.credentialPublicKey === undefined
    ) {
      throw new OwnerVerificationError(
        'invalid-registration',
        'attested credential data is missing',
      )
    }
    const rawId =
      typeof response.rawId === 'string' && response.rawId !== ''
        ? fromBase64url(response.rawId, 'rawId')
        : typeof response.id === 'string'
          ? Buffer.from(response.id, 'base64url')
          : undefined
    if (rawId === undefined || !timingSafeEqual(rawId, authData.credentialId)) {
      throw new OwnerVerificationError(
        'invalid-registration',
        'credential id does not match authData',
      )
    }
    const stored = coseKeyToStored(authData.credentialPublicKey)
    return {
      credentialId: base64url(authData.credentialId),
      publicKey: JSON.stringify(stored),
      rpId: this.rpId,
      origin: this.origin,
      userVerified: true,
      ...(pending.label === undefined ? {} : { label: pending.label }),
    }
  }

  private verifyAssertionCredential(pending: PendingAssertion, credential: unknown): OwnerProof {
    const response = this.credentialResponse(credential)
    if (response.type !== 'public-key') {
      throw new OwnerVerificationError('invalid-assertion', 'credential type must be public-key')
    }
    const rawId =
      typeof response.rawId === 'string' && response.rawId !== ''
        ? fromBase64url(response.rawId, 'rawId')
        : typeof response.id === 'string'
          ? Buffer.from(response.id, 'base64url')
          : undefined
    if (rawId === undefined || base64url(rawId) !== pending.unsigned.credentialId) {
      throw new OwnerVerificationError('invalid-assertion', 'assertion uses another credential')
    }
    const clientDataJSON = fromBase64url(response.response?.clientDataJSON, 'clientDataJSON')
    const authenticatorData = fromBase64url(
      response.response?.authenticatorData,
      'authenticatorData',
    )
    const signature = fromBase64url(response.response?.signature, 'signature', MAX_SIGNATURE_BYTES)
    parseClientData(clientDataJSON, 'webauthn.get', pending.challenge, this.origin)
    const auth = parseAuthenticatorData(authenticatorData)
    if (!auth.rpIdHash.equals(sha256(this.rpId))) {
      throw new OwnerVerificationError('invalid-assertion', 'RP ID hash does not match')
    }
    checkFlags(auth.flags)
    const valid = verifyWithStoredKey(
      pending.devicePublicKey,
      Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
      signature,
    )
    if (!valid) {
      throw new OwnerVerificationError('invalid-assertion', 'assertion signature is invalid')
    }
    const composite = {
      version: 1,
      credentialId: pending.unsigned.credentialId,
      authenticatorData: base64url(authenticatorData),
      clientDataJSON: base64url(clientDataJSON),
      signature: base64url(signature),
    }
    return {
      ...pending.unsigned,
      signature: base64url(Buffer.from(JSON.stringify(composite), 'utf8')),
    }
  }

  private credentialResponse(credential: unknown): CredentialResponse {
    const value =
      typeof credential === 'object' &&
      credential !== null &&
      'response' in credential &&
      typeof (credential as { response?: unknown }).response === 'object'
        ? credential
        : typeof credential === 'object' && credential !== null && 'id' in credential
          ? credential
          : undefined
    if (value === undefined) {
      throw new OwnerVerificationError('invalid-request', 'credential response is missing')
    }
    return value as CredentialResponse
  }

  private parseCompositeSignature(value: string): {
    readonly version: number
    readonly credentialId: string
    readonly authenticatorData: Buffer
    readonly clientDataJSON: Buffer
    readonly signature: Buffer
  } {
    const raw = fromBase64url(value, 'signature', 10_000_000)
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new OwnerVerificationError('invalid-assertion', 'synthetic signature is not JSON')
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new OwnerVerificationError('invalid-assertion', 'synthetic signature is invalid')
    }
    const valueRecord = parsed as Record<string, unknown>
    if (valueRecord.version !== 1 || typeof valueRecord.credentialId !== 'string') {
      throw new OwnerVerificationError(
        'invalid-assertion',
        'synthetic signature version is invalid',
      )
    }
    return {
      version: 1,
      credentialId: valueRecord.credentialId,
      authenticatorData: fromBase64url(valueRecord.authenticatorData, 'authenticatorData'),
      clientDataJSON: fromBase64url(valueRecord.clientDataJSON, 'clientDataJSON'),
      signature: fromBase64url(valueRecord.signature, 'signature', MAX_SIGNATURE_BYTES),
    }
  }

  private assertRunning(): void {
    if (this.status.state === 'unavailable') {
      throw new OwnerVerificationError(
        'owner-ui-unavailable',
        this.status.error?.message ?? 'owner verification service is unavailable',
      )
    }
    if (this.status.state !== 'running') {
      throw new OwnerVerificationError('not-started', 'owner verification service is not started')
    }
  }

  private requirePending<T extends PendingRequest['kind']>(
    requestId: string,
    kind: T,
  ): Extract<PendingRequest, { kind: T }> {
    this.expireDue()
    const pending = this.pending.get(requestId)
    if (pending === undefined || pending.kind !== kind) {
      throw new OwnerVerificationError('invalid-request', 'owner verification request is unknown')
    }
    if (pending.state !== 'pending') {
      throw new OwnerVerificationError(
        'invalid-request',
        'owner verification request is already closed',
      )
    }
    return pending as Extract<PendingRequest, { kind: T }>
  }

  private fail(pending: PendingRequest, error: unknown): void {
    pending.state = 'failed'
    pending.error =
      error instanceof OwnerVerificationError
        ? { code: error.code, message: error.message }
        : {
            code: 'invalid-request',
            message: error instanceof Error ? error.message : 'verification failed',
          }
  }

  private expireDue(): void {
    const now = this.now()
    for (const pending of this.pending.values()) {
      if (pending.state === 'pending' && now >= pending.expiresAt) {
        pending.state = 'failed'
        pending.error = { code: 'timed-out', message: 'owner verification timed out' }
      }
    }
    if (this.pending.size > 128) {
      for (const [id, pending] of this.pending) {
        if (pending.state !== 'pending' || now >= pending.expiresAt) this.pending.delete(id)
      }
    }
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? '/', this.origin)
      if (url.origin !== this.origin) {
        jsonResponse(response, 403, { error: 'origin mismatch' })
        return
      }
      if (request.method === 'GET' && url.pathname === '/') {
        const html = OWNER_PAGE
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy':
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
          'content-length': Buffer.byteLength(html),
        })
        response.end(html)
        return
      }
      if (request.method === 'GET' && url.pathname === '/api/owner/request') {
        const view = this.describeForPage(url.searchParams.get('id') ?? '')
        if (view === undefined) {
          jsonResponse(response, 404, { state: 'missing' })
          return
        }
        jsonResponse(response, 200, view)
        return
      }
      if (request.method === 'POST' && url.pathname === '/api/owner/fail') {
        if (request.headers.origin !== undefined && request.headers.origin !== this.origin) {
          jsonResponse(response, 403, { error: 'origin mismatch' })
          return
        }
        const body = await readJsonBody(request)
        const record =
          typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
        const view = this.failRequest(
          url.searchParams.get('id') ?? '',
          typeof record.code === 'string' ? record.code : 'invalid-request',
          typeof record.message === 'string' ? record.message : undefined,
        )
        jsonResponse(response, 200, { ok: true, request: view })
        return
      }
      if (
        request.method === 'POST' &&
        (url.pathname === '/api/owner/register' || url.pathname === '/api/owner/assert')
      ) {
        if (request.headers.origin !== undefined && request.headers.origin !== this.origin) {
          jsonResponse(response, 403, { error: 'origin mismatch' })
          return
        }
        const body = await readJsonBody(request)
        if (typeof body !== 'object' || body === null || !('response' in body)) {
          jsonResponse(response, 400, { error: 'credential response is required' })
          return
        }
        const id = url.searchParams.get('id') ?? ''
        if (url.pathname === '/api/owner/register') {
          const registration = this.completeRegistration(
            id,
            (body as { response: unknown }).response,
          )
          jsonResponse(response, 200, { ok: true, registration })
        } else {
          const proof = this.completeAssertion(id, (body as { response: unknown }).response)
          jsonResponse(response, 200, { ok: true, proof })
        }
        return
      }
      jsonResponse(response, 404, { error: 'not found' })
    } catch (error) {
      const code = error instanceof OwnerVerificationError ? error.code : 'invalid-request'
      jsonResponse(response, code === 'timed-out' ? 410 : 400, {
        error: error instanceof Error ? error.message : 'owner verification failed',
        code,
      })
    }
  }

  private describeForPage(requestId: string): unknown {
    this.expireDue()
    const pending = this.pending.get(requestId)
    if (pending === undefined) return undefined
    const base = { requestId, kind: pending.kind, state: pending.state }
    if (pending.state !== 'pending') return base
    if (pending.kind === 'registration') {
      return {
        ...base,
        options: {
          kind: 'registration',
          challenge: pending.challenge,
          rpId: this.rpId,
          timeout: this.defaultTtlMs,
          context: {
            title: 'Enroll this device as an owner authenticator',
            ...(pending.label === undefined ? {} : { detail: pending.label }),
          },
        },
      }
    }
    return {
      ...base,
      options: {
        kind: 'assertion',
        challenge: pending.challenge,
        rpId: this.rpId,
        timeout: Math.max(1, pending.expiresAt - this.now()),
        allowCredentials: [{ type: 'public-key', id: pending.unsigned.credentialId }],
        ...(pending.context === undefined ? {} : { context: pending.context }),
      },
    }
  }
}
