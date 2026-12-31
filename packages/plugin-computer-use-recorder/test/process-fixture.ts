import { readFile } from 'node:fs/promises'

export function delayedCloseScript(paths: {
  ready: string
  release: string
  marker: string
}): string {
  const grandchild = [
    "const fs=require('node:fs')",
    `const release=${JSON.stringify(paths.release)}`,
    `const marker=${JSON.stringify(paths.marker)}`,
    "const timer=setInterval(()=>{if(fs.existsSync(release)){fs.writeFileSync(marker,'done');clearInterval(timer);process.exit(0)}},10)",
    'setTimeout(()=>{clearInterval(timer);process.exit(0)},3000)',
  ].join(';')
  return [
    "const {spawn}=require('node:child_process')",
    "const fs=require('node:fs')",
    `const child=spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:['ignore',1,2],detached:true})`,
    'child.unref()',
    "child.on('error',()=>process.exit(1))",
    `fs.writeFileSync(${JSON.stringify(paths.ready)},'ready')`,
    'setInterval(()=>{},1000)',
  ].join(';')
}

export async function waitForFile(path: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      await readFile(path)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  throw new Error(`file was not created: ${path}`)
}
