import { describe, expect, it } from 'vitest'
import { roleChangeKinds, roleLabel, roleOfNode } from '../../src/client/roles.js'

describe('remote-agents node role transitions', () => {
  it('derives the trusted node role from voter and worker membership', () => {
    expect(roleOfNode(['pc-a'], ['pc-b'], 'pc-a')).toBe('voter')
    expect(roleOfNode(['pc-a'], ['pc-b'], 'pc-b')).toBe('worker')
    expect(roleOfNode(['pc-a', 'pc-b'], ['pc-b'], 'pc-b')).toBe('both')
    expect(roleOfNode(['pc-a'], [], 'pc-b')).toBe('none')
    expect(roleLabel('none')).toBe('Paired only')
  })

  it('requests only the membership proofs needed for the target role', () => {
    expect(roleChangeKinds('both', 'voter')).toEqual(['worker.remove'])
    expect(roleChangeKinds('voter', 'both')).toEqual(['worker.add'])
    expect(roleChangeKinds('worker', 'both')).toEqual(['voter.add'])
    expect(roleChangeKinds('voter', 'worker')).toEqual(['voter.remove', 'worker.add'])
    expect(roleChangeKinds('both', 'worker')).toEqual(['voter.remove'])
    expect(roleChangeKinds('worker', 'voter')).toEqual(['worker.remove', 'voter.add'])
    expect(roleChangeKinds('none', 'worker')).toEqual(['worker.add'])
    expect(roleChangeKinds('none', 'voter')).toEqual(['voter.add'])
    expect(roleChangeKinds('none', 'both')).toEqual(['voter.add', 'worker.add'])
    expect(roleChangeKinds('voter', 'voter')).toEqual([])
  })
})
