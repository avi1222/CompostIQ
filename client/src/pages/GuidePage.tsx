import React, { useEffect, useState } from 'react';
import { BookOpen, Download } from 'lucide-react';
import { apiFetch } from '../api/client';

interface GuideSection {
  id: string;
  title: string;
  summary: string;
  bodyMarkdown: string;
}

export function GuidePage() {
  const [sections, setSections] = useState<GuideSection[]>([]);
  const [pdfAvailable, setPdfAvailable] = useState(false);

  useEffect(() => {
    apiFetch<{ sections: GuideSection[]; pdfAvailable: boolean }>('/api/guide').then((res) => {
      setSections(res.sections);
      setPdfAvailable(res.pdfAvailable);
    });
  }, []);

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F] flex items-center gap-2">
            <BookOpen className="h-5 w-5" />
            CompostIQ Role-Tailored Field Guidebook
          </h1>
          <p className="text-xs text-[#5A4632]">
            Filtered to your signed-in role. Download the full illustrated PDF handbook with live screenshots for offline reference.
          </p>
        </div>

        <a
          href="/api/guide/pdf"
          download="CompostIQ_Guidebook.pdf"
          data-testid="download-guide-pdf"
          className={`btn-forest inline-flex items-center gap-1.5 px-3.5 py-2 text-xs ${
            pdfAvailable ? '' : 'opacity-70'
          }`}
        >
          <Download className="h-4 w-4" />
          Download Full PDF Guidebook
        </a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {sections.map((sec) => (
          <section key={sec.id} className="surface-card p-4 space-y-2">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] border-b border-[#8FA68C] pb-1.5">
              {sec.title}
            </h2>
            <p className="text-xs font-semibold text-[#5A4632]">{sec.summary}</p>
            <div className="space-y-1.5 text-xs text-[#1F3D2F] whitespace-pre-wrap leading-relaxed">
              {sec.bodyMarkdown}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
