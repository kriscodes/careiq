import { body, id } from '../../../workflow/policy.js';
import { completeUpload, reserveUpload } from '../uploads.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function reserveStaffUpload({ client, tenant, target, input }: WorkflowCommand) {
  return reserveUpload(
    client,
    tenant,
    target,
    body(input, [
      'documentTypeId',
      'requirementId',
      'existingDocumentId',
      'baseVersionId',
      'file',
      'title',
    ]),
  );
}

async function completeStaffUpload({ client, tenant, target, input, context }: WorkflowCommand) {
  return completeUpload(client, tenant, id(target), body(input, ['sha256', 'sizeBytes']), context);
}

export const uploadCommands: CommandHandlers = {
  'uploads.reservation': reserveStaffUpload,
  'uploads.completion': completeStaffUpload,
};
