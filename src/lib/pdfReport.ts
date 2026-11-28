import { jsPDF } from 'jspdf';
import type { AnalysisResultRecord, ReportRecord } from '../shared/types';

export function exportForensicReportPdf(params: {
  agencyName: string;
  report: Partial<ReportRecord>;
  analysis?: AnalysisResultRecord | null;
}): void {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const margin = 48;
  const maxWidth = 612 - margin * 2;
  let y = 52;

  const addWrappedText = (text: string, size = 10, color: [number, number, number] = [30, 41, 59], bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines = doc.splitTextToSize(text || 'N/A', maxWidth) as string[];
    for (const line of lines) {
      if (y > 730) {
        doc.addPage();
        y = 52;
      }
      doc.text(line, margin, y);
      y += size + 4;
    }
    y += 6;
  };

  // Header band
  doc.setFillColor(15, 22, 35);
  doc.rect(0, 0, 612, 86, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(6, 182, 212);
  doc.text('AI EVIDENCE ANALYZER', margin, 36);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(226, 232, 240);
  doc.text(`${params.agencyName} — Official Forensic Documentation`, margin, 54);
  doc.text(`Generated: ${new Date().toISOString()}`, margin, 70);

  y = 112;

  addWrappedText(params.report.title || 'Forensic Examination Report', 15, [15, 23, 42], true);
  addWrappedText(
    `Report #: ${params.report.reportNumber || 'DRAFT'}  |  Case #: ${params.report.caseNumber || 'N/A'}  |  Type: ${params.report.reportType || 'Forensic Report'}`,
    10,
    [71, 85, 105],
    true
  );

  if (params.report.evidenceCode) {
    addWrappedText(`Evidence Reference: ${params.report.evidenceCode}`, 10, [71, 85, 105], false);
  }

  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y, 612 - margin, y);
  y += 16;

  addWrappedText('1. HUMAN ANALYST / INVESTIGATOR CONCLUSIONS (AUTHORITATIVE RECORD)', 11, [15, 23, 42], true);
  addWrappedText(params.report.humanConclusions || 'Pending human conclusion.', 10, [30, 41, 59]);

  if (params.report.aiContentSummary || params.analysis) {
    addWrappedText(
      '2. AI-ASSISTED INVESTIGATIVE LEADS (NON-EVIDENTIARY — REQUIRES HUMAN CORROBORATION)',
      11,
      [8, 145, 178],
      true
    );

    if (params.analysis) {
      addWrappedText(
        `Model: ${params.analysis.modelUsed} | Processed: ${params.analysis.processingTimestamp} | File Ref: ${params.analysis.originalFileRef}`,
        9,
        [71, 85, 105]
      );
      addWrappedText('Observed Information (Factual):', 10, [15, 23, 42], true);
      addWrappedText(params.analysis.observedInformation, 10, [30, 41, 59]);

      addWrappedText('AI-Generated Investigative Leads:', 10, [15, 23, 42], true);
      const findings = Array.isArray(params.analysis.aiFindings) ? params.analysis.aiFindings : [];
      for (const f of findings) {
        addWrappedText(
          `• [${f.category} / ${f.confidence}]: ${f.observation} — Lead: ${f.investigativeLead}`,
          9.5,
          [30, 41, 59]
        );
      }

      addWrappedText('Uncertainties & Limitations:', 10, [180, 83, 9], true);
      addWrappedText(params.analysis.uncertaintiesLimitations, 10, [30, 41, 59]);
      addWrappedText(
        `Confidence Indicator: ${params.analysis.confidenceScore}/100 — ${params.analysis.confidenceExplanation}`,
        9.5,
        [71, 85, 105]
      );
    } else {
      addWrappedText(params.report.aiContentSummary || '', 10, [30, 41, 59]);
    }
  }

  addWrappedText(
    `Attribution: Prepared by ${params.report.createdByName || 'Authorized Staff'} | Review Status: ${params.report.status || 'SUBMITTED'}${params.report.reviewedByName ? ` | Reviewed by: ${params.report.reviewedByName}` : ''}`,
    9,
    [100, 116, 139]
  );

  const filename = `${(params.report.reportNumber || 'forensic_report').replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  doc.save(filename);
}
