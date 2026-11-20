import type { AgentCapabilityDeclaration, AgentContractMetadata } from '@ducking-mind/proxy-app-sdk'
export const agentMetadata: AgentContractMetadata
export function registerAgentTools(
  registry: { register(declaration: AgentCapabilityDeclaration, handler?: ((input: unknown, context: unknown) => unknown) | undefined): (() => void) | undefined },
  app?: { id: string; version: string; name: string },
): Array<() => void>
