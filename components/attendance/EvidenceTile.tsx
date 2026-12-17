import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { FileText, Loader2, AlertCircle, Download } from 'lucide-react';
import type { FieldReportEvidence } from '../../types';
import { evidenceUrl } from '../../services/fieldReportMedia';
import { openExternal } from '../../utils/urlHandler';

/** One field report attachment: photo, video or document. Private files load via a signed URL. */
const EvidenceTile: React.FC<{ ev: FieldReportEvidence }> = ({ ev }) => {
  const [src, setSrc] = useState<string | null>(ev.path ? null : ev.url);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!ev.path) return;
    let cancelled = false;
    evidenceUrl(ev)
      .then(url => { if (!cancelled) setSrc(url); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [ev.path, ev.url]);

  const caption = `${ev.category} • ${format(new Date(ev.timestamp), 'HH:mm')}`;

  if (failed) {
    return (
      <div className="aspect-square rounded-xl border border-border bg-muted/20 flex flex-col items-center justify-center text-muted text-[11px] gap-1">
        <AlertCircle className="h-5 w-5" />Could not load
      </div>
    );
  }
  if (!src) {
    return (
      <div className="aspect-square rounded-xl border border-border bg-muted/20 flex items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted" />
      </div>
    );
  }

  if (ev.type === 'video') {
    return (
      <div className="col-span-2 rounded-xl overflow-hidden border border-border bg-black">
        <video src={src} controls preload="metadata" className="w-full max-h-72" />
        <p className="px-2 py-1 text-[11px] text-white/80 truncate">{ev.name ?? 'Video'} • {caption}</p>
      </div>
    );
  }

  if (ev.type === 'document' || ev.type === 'pdf') {
    return (
      <button
        type="button"
        onClick={() => openExternal(src)}
        className="col-span-2 flex items-center gap-3 rounded-xl border border-border p-3 text-left hover:bg-muted/10"
      >
        <FileText className="h-6 w-6 text-accent flex-shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-primary-text">{ev.name ?? 'Document'}</span>
          <span className="block text-[11px] text-muted">
            {caption}{ev.size != null && ` • ${(ev.size / 1024 / 1024).toFixed(1)} MB`}
          </span>
        </span>
        <Download className="h-4 w-4 text-muted" />
      </button>
    );
  }

  return (
    <div className="group relative aspect-square rounded-xl overflow-hidden border border-border bg-muted/20">
      <img src={src} alt="Field evidence" className="w-full h-full object-cover transition-transform group-hover:scale-110" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-2">
        <span className="text-[11px] text-white font-medium uppercase">{caption}</span>
      </div>
    </div>
  );
};

export default EvidenceTile;
