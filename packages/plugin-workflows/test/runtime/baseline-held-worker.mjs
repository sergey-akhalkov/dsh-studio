import { parentPort } from 'node:worker_threads'

// Advertise readiness but leave every heavy task (Git/digest, signature,
// evidence verification, snapshot work) unresolved until the host disposes us.
parentPort?.postMessage({ type: 'heavy/ready' })
parentPort?.on('message', () => undefined)
