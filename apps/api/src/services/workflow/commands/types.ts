import type { TenantContext } from '../../../middleware/tenant-context.js';
import type { CommandContext, QueryClient } from '../../../workflow/transaction.js';
import type { commandResult } from '../records.js';

export type WorkflowCommand = {
  client: QueryClient;
  tenant: TenantContext;
  action: string;
  target: string;
  input: unknown;
  context: CommandContext;
};

/** Runs inside the command's transaction, after its idempotency check. */
type CommandHandler = (command: WorkflowCommand) => Promise<ReturnType<typeof commandResult>>;

export type CommandHandlers = Record<string, CommandHandler>;
