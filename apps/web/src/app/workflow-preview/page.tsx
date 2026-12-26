import { notFound } from 'next/navigation';
import { WorkflowPreview } from '@/components/workflow/WorkflowPreview';
import { previewEnabled } from '@/lib/web-config';
export default function WorkflowPreviewPage() {
  if (!previewEnabled(process.env.NODE_ENV)) {
    notFound();
  }
  return <WorkflowPreview />;
}
