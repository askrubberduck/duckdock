// The mock's public path (DUCKDOCK_MOCK=1, the app's and TUI's tests): its modules are in ./mock/.
export { createMockClient } from './mock/index.ts'
export { mockInstall, mockLimits, mockOut } from './mock/seed.ts'
export { mockSsh } from './mock/ssh.ts'
export { mockTickets } from './mock/tickets.ts'
