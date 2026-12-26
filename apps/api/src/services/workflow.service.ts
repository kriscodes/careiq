import type { TenantContext } from '../middleware/tenant-context.js';
import { WorkflowError } from '../workflow/policy.js';
import { type CommandContext, command } from '../workflow/transaction.js';
import { commandHandlers } from './workflow/commands/index.js';

export async function execute(
  tenant: TenantContext,
  action: string,
  target: string,
  input: unknown,
  context: CommandContext,
) {
  if (action === 'form-changes.decisions') {
    return (await import('./form-changes.service.js')).decideFormChange(
      tenant,
      target,
      input,
      context,
    );
  }
  if (action.startsWith('paperwork.')) {
    return (await import('./patient-paperwork.service.js')).executePaperwork(
      tenant,
      action,
      target,
      input,
      context,
    );
  }
  return command(tenant, action, target, input, context, async (client) => {
    const handler = commandHandlers.get(action);
    if (!handler) {
      throw new WorkflowError('UNKNOWN_COMMAND', 404);
    }
    return handler({ client, tenant, action, target, input, context });
  });
}

export { activity, operation } from './workflow/activity.js';
export { createGeneratedDocument, documentContent, observeContent } from './workflow/documents.js';
export { editState } from './workflow/edit-state.js';
export {
  exchangePatientSession,
  patientCommand,
  patientDecline,
  patientDocument,
  patientRequest,
  patientTransaction,
} from './workflow/patient-session.js';
export { patientCompletion } from './workflow/patient-signing.js';
export {
  patientUploadCompletion,
  patientUploadContent,
  patientUploadReservation,
} from './workflow/patient-uploads.js';
export { insert, update } from './workflow/records.js';
export { deliveryReceipt, issueGrant, localDelivery } from './workflow/requests.js';
export { availability, locationDate, providerAvailability } from './workflow/scheduling.js';
export { type WorkflowCapabilities, snapshot } from './workflow/snapshot.js';
export { freezePrepared, templatePreview } from './workflow/templates.js';
export { putUpload } from './workflow/uploads.js';
