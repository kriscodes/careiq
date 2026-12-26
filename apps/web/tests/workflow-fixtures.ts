import {
  Children,
  createElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PermissionCheck } from '../src/components/workflow/workspace/workspace-model';
import {
  allowed,
  type WorkflowAdapter,
  type WorkflowAppointment,
  type WorkflowDocument,
  type WorkflowSnapshot,
} from '../src/lib/api/workflow';

/** Synthetic records for rendering the workflow screens in Node. */
export const patient = {
  id: 'patient-1',
  firstName: 'Avery',
  lastName: 'Example',
  email: 'avery@example.test',
  phone: null,
};
export const insuranceRequirement = {
  id: 'requirement-insurance',
  label: 'Insurance card',
  documentTypeId: 'type-insurance',
  progressState: 'missing',
};
export const visit: WorkflowAppointment = {
  id: 'visit-1',
  patientId: patient.id,
  providerId: 'provider-1',
  visitTypeId: 'visit-type-1',
  scheduledAt: '2026-10-16T14:00:00.000Z',
  endsAt: '2026-10-16T14:45:00.000Z',
  status: 'scheduled',
  reason: 'Annual visit',
  requirements: [insuranceRequirement],
};
export const insuranceCard: WorkflowDocument = {
  id: 'document-1',
  patientId: patient.id,
  documentTypeId: 'type-insurance',
  title: 'Insurance card front',
  currentVersionId: 'version-1',
  currentVersion: {
    id: 'version-1',
    versionNumber: 1,
    originalFilename: 'card.png',
    status: 'available',
    review: { id: 'review-1', decision: 'accepted' },
  },
};

export function snapshot(changes: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
  return {
    timeZone: 'America/New_York',
    asOf: '2026-10-16T12:00:00.000Z',
    patients: [patient],
    appointments: [visit],
    documents: [insuranceCard],
    templates: [],
    requests: [],
    workItems: [],
    providers: [{ id: 'provider-1', name: 'Dr. Rivera' }],
    visitTypes: [{ id: 'visit-type-1', name: 'Annual exam', defaultDurationMinutes: 45 }],
    documentTypes: [{ id: 'type-insurance', name: 'Insurance card' }],
    ...changes,
  };
}

/** The app's own permission rules, for an administrator and for staff who can only read. */
const grant =
  (names: string[]): PermissionCheck =>
  (action, record) =>
    allowed(record, action, Object.fromEntries(names.map((name) => [name, true])));
const readPermissions = ['patientsRead', 'appointmentsRead', 'documentsRead'];
export const readOnly = grant(readPermissions);
export const fullAccess = grant([
  ...readPermissions,
  'patientsCreate',
  'patientsUpdate',
  'appointmentsCreate',
  'appointmentsUpdate',
  'documentsUpload',
  'documentsReview',
  'documentsArchive',
  'requestsSend',
  'requirementsWaive',
  'requirementsManage',
  'configurationManage',
  'activityRead',
  'workManage',
]);

const unexpected = async (): Promise<never> => {
  throw new Error('Rendering must not call the API.');
};
export const adapter: WorkflowAdapter = {
  load: unexpected,
  page: unexpected,
  detail: unexpected,
  command: unexpected,
  file: unexpected,
  upload: unexpected,
};

/** Call a component inside a render, then press one of its buttons without needing a browser. */
export function press<Props>(component: (props: Props) => ReactNode, props: Props, label: string) {
  const buttons: ReactElement<{ children?: ReactNode; disabled?: boolean; onClick(): void }>[] = [];
  const collect = (node: ReactNode) =>
    Children.forEach(node, (child) => {
      if (isValidElement<{ children?: ReactNode }>(child)) {
        if (child.type === 'button') {
          buttons.push(child as (typeof buttons)[number]);
        }
        collect(child.props.children);
      }
    });
  renderToStaticMarkup(
    createElement(function Probe() {
      collect(component(props));
      return null;
    }),
  );
  const text = (node: ReactNode) =>
    renderToStaticMarkup(createElement(Fragment, null, node)).replace(/<[^>]*>/g, '');
  const matches = buttons.filter((button) => text(button.props.children).startsWith(label));
  if (matches.length !== 1 || matches[0].props.disabled) {
    throw new Error(`Expected one enabled "${label}" button, found ${matches.length}.`);
  }
  matches[0].props.onClick();
}
