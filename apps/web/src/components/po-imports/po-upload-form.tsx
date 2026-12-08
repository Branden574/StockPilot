'use client';

import { Loader2, Upload as UploadIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isControlFlow } from '@/lib/control-flow';
import { prettifyFileNameForDisplay } from '@/lib/po-imports/display-name';
import { requestFailedMessage } from '@/lib/request-failure';
import {
  parsePoImportAction,
  presignPoUploadAction,
  recordPoUploadAction,
} from '@/server/actions/po-imports';

import {
  PO_IMPORT_DISPLAY_NAME_MAX,
  normalizePoImportDisplayName,
  poImportDisplayNameError,
} from '@stockpilot/core';

const MAX_BYTES = 25 * 1024 * 1024;
const ACCEPT = ['application/pdf', 'text/csv'];

/**
 * What the form says when the file was uploaded and recorded but the step
 * that reads it got no answer (B40; the owner's own sentence for this one
 * place). The import exists, in PO imports, where Re-parse reads it again.
 */
export const PO_UPLOAD_NOT_READ_COPY = "The file was uploaded, but we couldn't start reading it.";

export function PoUploadForm() {
  const router = useRouter();
  const [file, setFile] = React.useState<File | null>(null);
  // The human name for this import. PREFILLED from the picked file's name so
  // the common case is one keystroke-free step, and fully editable — the
  // uploaded file itself is never renamed (file_name keeps the real filename).
  const [displayName, setDisplayName] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  function pickFile(next: File | null) {
    setFile(next);
    setDisplayName(next ? prettifyFileNameForDisplay(next.name) : '');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      toast.error('Pick a PDF or CSV file to upload.');
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error('File is over the 25 MB limit. Pick a smaller file.');
      return;
    }
    if (!ACCEPT.includes(file.type)) {
      toast.error('Only PDF or CSV uploads are supported.');
      return;
    }
    // The name is checked HERE, before the presign and the PUT — with the same
    // shared rules the action re-applies server-side, so this is a courtesy
    // check and not a control.
    //
    // Order is the whole point. This flow is presign → PUT to Storage →
    // recordPoUploadAction, so a name the action refuses would fail AFTER the
    // object is already written, leaving it in the bucket with no po_imports
    // row pointing at it. Every other field recordPoUploadAction validates is
    // computed from the file itself; this is the one a human types, so it is
    // the one that can realistically be wrong.
    //
    // Blank stays legal: null means "no name, fall back to file_name".
    const normalizedName = normalizePoImportDisplayName(displayName);
    if (normalizedName !== null) {
      const nameError = poImportDisplayNameError(normalizedName);
      if (nameError) {
        toast.error(nameError);
        return;
      }
    }
    setSubmitting(true);
    // Set once the upload is recorded: from then on the import exists.
    let recordedId: string | null = null;
    try {
      const presign = await presignPoUploadAction({
        fileName: file.name,
        fileMimeType: file.type,
        fileSize: file.size,
      });
      if (!presign.ok) {
        toast.error(presign.error.message);
        return;
      }

      // PUT the file directly to Supabase Storage
      const put = await fetch(presign.data.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type, 'x-upsert': 'true' },
        body: file,
      });
      if (!put.ok) {
        toast.error("Couldn't upload the file. Check your network and try again.");
        return;
      }

      // Compute checksum
      const ab = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', ab);
      const sha256 = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const sourceType: 'pdf' | 'csv' = file.type === 'application/pdf' ? 'pdf' : 'csv';
      const recorded = await recordPoUploadAction({
        storagePath: presign.data.storagePath,
        // The REAL uploaded filename, unchanged — this is what the detail page
        // shows as "Source file" and what troubleshooting needs.
        fileName: file.name,
        fileMimeType: file.type,
        fileSize: file.size,
        sha256,
        sourceType,
        // Separate field, separate column. Blank means "no name" (null).
        displayName,
      });
      if (!recorded.ok) {
        toast.error(recorded.error.message);
        return;
      }
      recordedId = recorded.data.id;
      if (recorded.data.duplicateOf) {
        // Still a genuine duplicate: the file's previous import is either
        // in-flight or produced a PO that is still live.
        toast.message('This file is already imported — opening that import.');
        router.push(`/dashboard/purchase-orders/imports/${recorded.data.duplicateOf}`);
        return;
      }
      if (recorded.data.reimportOfCancelled) {
        // The previous import's PO was CANCELLED, so this is a legitimate redo
        // (e.g. the original was approved against the wrong charter). The
        // cancelled PO and its import are preserved; this is a new import
        // linked back to them.
        const po = recorded.data.reimportOfCancelled.cancelledPoNumber;
        toast.success(
          po
            ? `Re-importing — the previous ${po} was cancelled. That record is kept for history.`
            : 'Re-importing — the previous purchase order was cancelled. That record is kept for history.',
        );
      }

      const parsed = await parsePoImportAction(recorded.data.id);
      if (!parsed.ok) {
        toast.error(parsed.error.message);
      }
      router.push(`/dashboard/purchase-orders/imports/${recorded.data.id}`);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      if (recordedId !== null) {
        // The upload was recorded and only the step that reads it got no
        // answer. The page stays put: opening the import with no connection
        // would become a full page load.
        toast.error(PO_UPLOAD_NOT_READ_COPY);
        return;
      }
      // No answer before the upload was recorded (the upload address, the
      // file itself, or the record step). Sending the same file again is
      // safe: an upload is recorded by its checksum, so a file that did land
      // opens its import instead of making a second one
      // (PoImportsService.createFromUpload, duplicateOf).
      toast.error(requestFailedMessage(e, 'upload the file'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="po-file">PO file (PDF or CSV)</Label>
        <Input
          id="po-file"
          type="file"
          accept={ACCEPT.join(',')}
          onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        />
        <p className="text-muted-foreground text-[12.5px]">
          Max 25 MB. Inventory will not be updated by this upload — receiving posts the actual stock
          change in a separate step.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="po-display-name">PO name</Label>
        <Input
          id="po-display-name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={PO_IMPORT_DISPLAY_NAME_MAX}
          placeholder="Example: August Restock Order"
        />
        <p className="text-muted-foreground text-[12.5px]">
          Give this import a name so it is easy to find later. Prefilled from the file name — edit
          it freely; the uploaded file keeps its own name.
        </p>
      </div>
      {/* The page's one accent button is the scan card's Extract with AI
          (DESIGN-SPEC 6.2: at most one accent and one ink per page), so this
          card commits its file with the ink primary. */}
      <Button type="submit" disabled={!file || submitting}>
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <UploadIcon className="h-4 w-4" />
        )}
        Upload &amp; parse
      </Button>
    </form>
  );
}
