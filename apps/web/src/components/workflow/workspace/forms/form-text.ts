import type { OpenModal } from '../workspace-model';

type FormKind = OpenModal['kind'];

const titleKeys: Record<FormKind, string> = {
  patient: 'workflow.text.aNewFaceAWarmWelcome',
  booking: 'workflow.booking.title',
  upload: 'workflow.text.addADocument',
  review: 'workflow.text.giveThisVersionALook',
  archive: 'workflow.text.archiveThisDocument',
  restore: 'workflow.text.restoreThisDocument',
  cancel: 'workflow.text.cancelThisAppointment',
  request: 'workflow.text.aLittleHelpGettingReady',
  template: 'workflow.text.createAFamiliarWelcome',
  prepare: 'workflow.text.prepareAPatientDocument',
  waiver: 'workflow.text.waiveThisRequirement',
  revoke: 'workflow.text.revokeThisWaiver',
  'request-cancel': 'workflow.text.cancelThisRequest',
  reconcile: 'workflow.text.updateThisVisitSChecklist',
  evidence: 'workflow.text.useAnExistingDocumentMessage',
};
const descriptionKeys: Partial<Record<FormKind, string>> = {
  booking: 'workflow.booking.description',
  upload: 'workflow.text.pdfJPEGOrPNGUpTo10MBFilesAreCheckedBeforeStaffCanReviewThem',
  review:
    'workflow.text.yourDecisionAppliesToThisExactVersionRejectedDocumentsDoNotSatisfyReadiness',
  archive: 'workflow.text.theFileAndItsHistoryStayPreservedRequirementsMayNeedNewEvidence',
  restore: 'workflow.text.restoringKeepsAllEarlierVersionsAndReviewHistory',
  cancel: 'workflow.text.thisRecordsTheCancellationAndUpdatesRelatedWork',
  template: 'workflow.text.publishedVersionsStayIntactAddTheFieldsPatientsOrStaffWillComplete',
  prepare: 'workflow.text.theServerWillRenderADocumentFromThePublishedTemplateAndTheseAnswers',
  request: 'workflow.text.createASecurePatientRequestThenConfirmDeliveryStatusInThePatientProfile',
  reconcile:
    'workflow.text.currentPublishedRulesReplaceThisVisitSSnapshotExistingEvidenceIsRecheckedRequirementsMayBecomeIncomplete',
  evidence:
    'workflow.text.theServerChecksTheDocumentSPatientTypeReviewSignatureAgeAndReusePolicyBeforeAttachingIt',
  waiver: 'workflow.text.includeAReasonAWaiverChangesReadinessAndLeavesAPermanentActivityRecord',
  revoke: 'workflow.text.includeAReasonThisRequirementWillNeedEvidenceAgain',
};
const submitKeys: Partial<Record<FormKind, string>> = {
  upload: 'workflow.text.uploadDocument',
  request: 'workflow.text.createRequest',
  review: 'workflow.text.saveReview',
  cancel: 'workflow.text.cancelAppointment',
  template: 'workflow.text.saveDraft',
  prepare: 'workflow.text.prepareDocument',
};
const savedKeys: Partial<Record<FormKind, string>> = {
  upload: 'workflow.text.fileReceivedCheckTheDocumentSProcessingStatusBeforeReview',
  prepare: 'workflow.text.documentPreparedForStaffReview',
  request: 'workflow.text.requestSavedCheckItsDeliveryStatusBelow',
};

/** Translation keys for a form's heading, description, submit button and saved message. */
export function formTextKeys(modal: OpenModal) {
  const { kind } = modal;
  const editingTitle =
    (kind === 'patient' && modal.patient && 'workflow.text.aLittleUpdate') ||
    (kind === 'booking' && modal.appointment && 'workflow.text.updateThisAppointment') ||
    (kind === 'upload' && modal.document && 'workflow.text.aFreshVersion') ||
    (kind === 'template' && modal.template && 'workflow.text.aNewDraft');
  return {
    title: editingTitle || titleKeys[kind],
    description:
      descriptionKeys[kind] ??
      'workflow.text.addTheDetailsBelowRequiredFieldsAreMarkedWithAnAsterisk',
    submit:
      kind === 'booking' && !modal.appointment
        ? 'workflow.booking.submit'
        : (submitKeys[kind] ?? 'workflow.text.saveChanges'),
    saved: savedKeys[kind] ?? 'workflow.text.changesSaved',
  };
}
