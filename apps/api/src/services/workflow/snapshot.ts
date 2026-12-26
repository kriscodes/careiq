import type { TenantContext } from '../../middleware/tenant-context.js';
import { camel, concurrency, readiness } from '../../workflow/policy.js';
import {
  type WorkflowCollection,
  type WorkflowReadOptions,
  loadWorkflowReadModel,
} from '../../workflow/read-model.js';
import { scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { currentIsoTime, patientDisplayName } from './records.js';

export type WorkflowCapabilities = Record<string, boolean>;

const appointmentTransitions: Readonly<Record<string, readonly string[]>> = {
  scheduled: ['confirmed', 'checked_in'],
  confirmed: ['checked_in'],
  checked_in: ['in_progress'],
  in_progress: ['completed'],
};

export async function snapshot(
  tenant: TenantContext,
  caps: WorkflowCapabilities,
  requestId: string,
  options: WorkflowReadOptions = {},
) {
  return scoped(
    tenant,
    async (client) => {
      const graph = await loadWorkflowReadModel(client, tenant, caps, options);
      const {
        location,
        patients,
        appointments,
        providers,
        visitTypes,
        documentTypes,
        documents,
        versions,
        objects,
        reviews,
        requirements,
        evidence,
        requests,
        requestItems,
        workItems,
        templates,
        templateVersions,
        packets,
        deliveries,
      } = graph;
      const primaryRecords = <T extends Record<string, unknown>>(
        collection: WorkflowCollection,
        records: T[],
      ) =>
        records.filter((record) =>
          graph.primaryIds[collection].some((recordId) => recordId === record.id),
        );
      const indexById = <T extends Record<string, unknown>>(records: T[]) =>
        new Map(records.map((record) => [record.id, record]));
      const patientMap = indexById(patients),
        providerMap = indexById(providers),
        objectMap = indexById(objects),
        docMap = indexById(documents),
        versionMap = indexById(versions),
        reqMap = indexById(requests);
      const reviewHead = (versionId: string) =>
        reviews.find(
          (r) =>
            r.document_version_id === versionId &&
            !reviews.some((n) => n.supersedes_review_id === r.id),
        );
      const presentDocumentVersion = (v: any) => {
        const f = objectMap.get(v.file_object_id);
        const review = reviewHead(v.id);
        return {
          ...camel(v),
          status: f?.status ?? 'unavailable',
          sha256: f?.sha256 ?? v.content_hash,
          originalFilename: f?.original_filename ?? null,
          contentType: f?.detected_media_type ?? f?.declared_media_type ?? null,
          sizeBytes: Number(f?.actual_bytes ?? f?.expected_bytes ?? 0),
          receivedAt: f?.uploaded_at ?? v.completed_at ?? null,
          review: review ? camel(review) : null,
        };
      };
      const presentRequirement = (r: any) => {
        const selected = evidence.find((e) => e.requirement_id === r.id && !e.revoked_at);
        const candidate = versions.find(
          (v) =>
            v.patient_id === r.patient_id &&
            docMap.get(v.document_id)?.document_type_id === r.document_type_id &&
            !docMap.get(v.document_id)?.archived_at,
        );
        const selectedVersion = selected && versionMap.get(selected.document_version_id);
        const doc = selectedVersion && docMap.get(selectedVersion.document_id);
        const file = selectedVersion && objectMap.get(selectedVersion.file_object_id);
        const head = selectedVersion && reviewHead(selectedVersion.id);
        const appointment = appointments.find((a) => a.id === r.appointment_id);
        const reasons: string[] = [];
        if (selectedVersion) {
          if (doc?.archived_at) {
            reasons.push('DOCUMENT_ARCHIVED');
          }
          if (file?.status !== 'available') {
            reasons.push('FILE_QUARANTINED');
          }
          if (
            r.review_required &&
            (!head || head.decision !== 'accepted' || head.id !== selected.accepted_review_id)
          ) {
            reasons.push('REVIEW_REQUIRED');
          }
          if (
            r.signature_required &&
            !packets.some(
              (p) => p.output_version_id === selectedVersion.id && p.state === 'completed',
            )
          ) {
            reasons.push('SIGNATURE_REQUIRED');
          }
          if (
            r.required_template_version_id &&
            r.required_template_version_id !== selectedVersion.template_version_id
          ) {
            reasons.push('TEMPLATE_VERSION_MISMATCH');
          }
          if (
            r.maximum_age_days &&
            appointment &&
            new Date(
              selectedVersion.completed_at ?? file?.uploaded_at ?? selectedVersion.received_at,
            ).getTime() <
              new Date(appointment.scheduled_at).getTime() - r.maximum_age_days * 86400000
          ) {
            reasons.push('DOCUMENT_EXPIRED');
          }
        }
        let progressState = 'missing';
        if (r.lifecycle_state === 'waived') {
          progressState = 'waived';
        } else if (selectedVersion && !reasons.length) {
          progressState = 'satisfied';
        } else if (candidate) {
          const f = objectMap.get(candidate.file_object_id);
          const h = reviewHead(candidate.id);
          progressState =
            f?.status === 'available'
              ? h?.decision === 'replacement_required'
                ? 'replacement_requested'
                : r.signature_required &&
                    !packets.some(
                      (p) => p.output_version_id === candidate.id && p.state === 'completed',
                    )
                  ? 'requested'
                  : 'needs_review'
              : 'processing';
        } else if (
          requestItems.some(
            (i) =>
              i.requirement_id === r.id && i.is_open && reqMap.get(i.request_id)?.state === 'open',
          )
        ) {
          progressState = 'requested';
        }
        return {
          ...concurrency(r),
          progressState,
          reasonCodes: reasons,
          candidateVersionId: caps.documentsRead ? (candidate?.id ?? null) : null,
          candidateDocumentId: caps.documentsRead ? (candidate?.document_id ?? null) : null,
          selectedEvidence:
            caps.documentsRead && selected
              ? { ...camel(selected), documentId: selectedVersion?.document_id ?? null }
              : null,
          documentType: camel(documentTypes.find((d) => d.id === r.document_type_id) ?? {}),
          allowedActions: [
            ...(caps.requirementsWaive && r.lifecycle_state === 'active' ? ['waive'] : []),
            ...(caps.requirementsWaive && r.lifecycle_state === 'waived' ? ['revoke_waiver'] : []),
            ...(caps.documentsReview && candidate ? ['review'] : []),
          ],
        };
      };
      const requirementDtos = requirements
        .filter((r) => r.lifecycle_state !== 'retired')
        .map(presentRequirement);
      const appointmentDtos = primaryRecords('appointments', appointments).map((a) => {
        const p = patientMap.get(a.patient_id),
          provider = providerMap.get(a.provider_id);
        const checklist = requirementDtos.filter((r) => r.appointmentId === a.id);
        return {
          ...concurrency(a),
          patient: { id: a.patient_id, displayName: p ? patientDisplayName(p) : 'Patient' },
          provider: provider ? { id: provider.id, displayName: provider.display_name } : null,
          timeZone: location.time_zone,
          requirements: checklist,
          readiness: readiness(checklist),
          allowedActions: [
            ...(caps.appointmentsUpdate
              ? [
                  'edit',
                  'cancel',
                  ...Object.keys({
                    confirmed: 1,
                    checked_in: 1,
                    in_progress: 1,
                    completed: 1,
                  }).filter((s) => appointmentTransitions[a.status]?.includes(s)),
                ]
              : []),
            ...(caps.requestsSend ? ['request_documents'] : []),
          ],
        };
      });
      const documentDtos = primaryRecords('documents', documents).map((d) => ({
        ...concurrency(d),
        documentType: camel(documentTypes.find((dt) => dt.id === d.document_type_id) ?? {}),
        versions: versions.filter((v) => v.document_id === d.id).map(presentDocumentVersion),
        currentVersion:
          d.current_version_id && versionMap.has(d.current_version_id)
            ? presentDocumentVersion(versionMap.get(d.current_version_id))
            : null,
        allowedActions: [
          ...(caps.documentsRead ? ['view', 'download'] : []),
          ...(caps.documentsReview ? ['review'] : []),
          ...(caps.documentsArchive ? [d.archived_at ? 'restore' : 'archive'] : []),
        ],
      }));
      const requestDtos = primaryRecords('requests', requests).map((r) => ({
        ...concurrency(r),
        recipientChannel: r.recipient_email ? 'email' : r.recipient_phone ? 'sms' : 'local_review',
        deliveryState: deliveries.find((d) => d.request_id === r.id)?.state ?? 'not_requested',
        items: requestItems.filter((i) => i.request_id === r.id).map(camel),
        allowedActions:
          caps.requestsSend && r.state === 'open' ? ['remind', 'reissue', 'cancel'] : [],
      }));
      const result = {
        location: camel(location),
        timeZone: location.time_zone,
        patients: primaryRecords('patients', patients).map((p) => ({
          ...concurrency(p),
          displayName: patientDisplayName(p),
        })),
        appointments: appointmentDtos,
        documents: caps.documentsRead ? documentDtos : [],
        requests: requestDtos,
        workItems: primaryRecords('workItems', workItems).map((w) => ({
          ...concurrency(w),
          patient: {
            id: w.patient_id,
            displayName: patientMap.has(w.patient_id)
              ? patientDisplayName(patientMap.get(w.patient_id)!)
              : 'Patient',
          },
        })),
        providers: primaryRecords('providers', providers).map(concurrency),
        visitTypes: primaryRecords('visitTypes', visitTypes).map(concurrency),
        documentTypes: primaryRecords('documentTypes', documentTypes).map(concurrency),
        templates: primaryRecords('templates', templates).map((tp) => ({
          ...concurrency(tp),
          versions: templateVersions.filter((v) => v.template_id === tp.id).map(concurrency),
        })),
        capabilities: caps,
        asOf: currentIsoTime(),
        summary: graph.summary,
        pagination: graph.pagination,
        relatedPagination: graph.relatedPagination,
        documentVersions: caps.documentsRead
          ? primaryRecords('documentVersions', versions).map(presentDocumentVersion)
          : [],
        templateVersions:
          caps.documentsRead || caps.configurationManage
            ? primaryRecords('templateVersions', templateVersions).map(concurrency)
            : [],
        collectionLimit: graph.collectionLimit,
        truncated: false,
      };
      const accessResources = [
        ...result.patients.map((p) => ({
          resourceType: 'patient',
          resourceId: p.id,
          patientId: p.id,
        })),
        ...result.appointments.map((a) => ({
          resourceType: 'appointment',
          resourceId: a.id,
          patientId: a.patientId,
        })),
        ...result.documents.flatMap((d) => [
          { resourceType: 'document', resourceId: d.id, patientId: d.patientId },
          ...d.versions.map((v: any) => ({
            resourceType: 'document_version',
            resourceId: v.id,
            patientId: d.patientId,
          })),
        ]),
        ...result.requests.map((r) => ({
          resourceType: 'request',
          resourceId: r.id,
          patientId: r.patientId,
        })),
        ...result.workItems.map((w) => ({
          resourceType: 'work_item',
          resourceId: w.id,
          patientId: w.patientId,
        })),
        ...result.documentVersions.map((v) => ({
          resourceType: 'document_version',
          resourceId: v.id,
          patientId: v.patientId,
        })),
      ];
      for (let batch = 0; batch < Math.max(1, accessResources.length); batch += 500) {
        await recordWorkflowAudit(client, tenant, {
          action: 'workspace.read',
          entityType: 'workspace',
          requestId,
          metadata: { count: Math.min(500, accessResources.length - batch) },
          resources: accessResources.slice(batch, batch + 500),
        });
      }
      return result;
    },
    requestId,
    true,
  );
}
