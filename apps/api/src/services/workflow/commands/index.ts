import { appointmentCommands } from './appointments.js';
import { configurationCommands } from './configuration.js';
import { documentCommands } from './documents.js';
import { patientCommands } from './patients.js';
import { providerCommands } from './providers.js';
import { requestCommands } from './requests.js';
import { requirementCommands } from './requirements.js';
import { templateCommands } from './templates.js';
import { uploadCommands } from './uploads.js';
import { workItemCommands } from './work-items.js';

/** Every staff command by action name. A Map keeps inherited object keys from matching. */
export const commandHandlers = new Map(
  Object.entries({
    ...appointmentCommands,
    ...configurationCommands,
    ...documentCommands,
    ...patientCommands,
    ...providerCommands,
    ...requestCommands,
    ...requirementCommands,
    ...templateCommands,
    ...uploadCommands,
    ...workItemCommands,
  }),
);
