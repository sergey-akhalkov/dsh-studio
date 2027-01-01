import z from '@deepseek-ai/schemastery'

export interface Config {}

export const Config: ReturnType<typeof z.object> = z.object({})
