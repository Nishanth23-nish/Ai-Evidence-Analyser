import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';
import type { AnalysisFindingItem, AnalysisType, GroundingSource } from '../shared/types';
import {
  formatAiServiceError,
  isTransientAiError,
  normalizeGroundingSources,
  sanitizeConfidenceScore,
  stripJsonCodeFences,
} from '../shared/forensicsRules';

const AI_REQUEST_TIMEOUT_MS = 55000;
const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024;

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s. Please retry.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withTransientRetry<T>(
  operation: () => Promise<T>,
  delaysMs: number[] = [1500, 3000]
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt === delaysMs.length || !isTransientAiError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
  throw lastError;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured in server secrets. Configure GEMINI_API_KEY in Settings > Secrets to run live AI forensic analysis.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface StructuredForensicOutput {
  modelUsed: string;
  observedInformation: string;
  aiFindings: AnalysisFindingItem[];
  potentiallyRelevantDetails: string;
  uncertaintiesLimitations: string;
  confidenceScore: number;
  confidenceExplanation: string;
  extractedText: string;
  timelineEvents: Array<{ timestamp: string; event: string; note: string }>;
  generatedReportSummary: string;
  groundingSummary?: string;
  groundingSources?: GroundingSource[];
}

export interface SearchGroundingOutput {
  modelUsed: string;
  summary: string;
  sources: GroundingSource[];
  searchQueries: string[];
}

const FORENSIC_SYSTEM_INSTRUCTION = `You are a digital forensic analysis assistant supporting licensed investigators and forensic analysts.
Strict evidentiary rules:
1. Clearly distinguish DIRECTLY OBSERVED INFORMATION (strictly factual visual/audible/textual observations) from AI-GENERATED FINDINGS (interpretive investigative leads).
2. NEVER identify a real person or claim someone committed a crime, is guilty, or has criminal intent.
3. NEVER present an AI interpretation as proven forensic fact. Frame leads cautiously ("consistent with", "warrants verification", "appears to show").
4. Explicitly state UNCERTAINTIES AND LIMITATIONS (lighting, occlusion, compression artifacts, resolution limits, missing context, noisy audio).
5. Do not fabricate timestamps, text, or objects that are not genuinely present in the supplied evidence.`;

const FORENSIC_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    observedInformation: {
      type: Type.STRING,
      description: 'Strictly factual, directly observable elements in the evidence without speculation.',
    },
    aiFindings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          observation: { type: Type.STRING },
          investigativeLead: { type: Type.STRING },
          confidence: { type: Type.STRING },
        },
        required: ['category', 'observation', 'investigativeLead', 'confidence'],
      },
    },
    potentiallyRelevantDetails: {
      type: Type.STRING,
      description: 'Notable anomalies, objects, structural markers, or cross-reference points for human review.',
    },
    uncertaintiesLimitations: {
      type: Type.STRING,
      description: 'Explicit limitations such as glare, blur, angle, missing metadata, or ambiguous audio.',
    },
    confidenceScore: {
      type: Type.INTEGER,
      description: 'Overall confidence integer from 0 to 100 reflecting evidence clarity.',
    },
    confidenceExplanation: {
      type: Type.STRING,
      description: 'Explanation of why the confidence score was assigned.',
    },
    extractedText: {
      type: Type.STRING,
      description: 'Visible text via OCR or audio speech transcript with timestamps if available.',
    },
    timelineEvents: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          timestamp: { type: Type.STRING },
          event: { type: Type.STRING },
          note: { type: Type.STRING },
        },
        required: ['timestamp', 'event', 'note'],
      },
    },
    generatedReportSummary: {
      type: Type.STRING,
      description: 'Concise executive forensic summary noting AI-assisted lead status requiring human review.',
    },
  },
  required: [
    'observedInformation',
    'aiFindings',
    'potentiallyRelevantDetails',
    'uncertaintiesLimitations',
    'confidenceScore',
    'confidenceExplanation',
    'extractedText',
    'timelineEvents',
    'generatedReportSummary',
  ],
};

function buildPromptForAnalysisType(
  analysisType: AnalysisType,
  evidenceTitle: string,
  instructions: string,
  compareTitle?: string
): string {
  const custom = instructions ? `\nAnalyst Instructions: ${instructions}` : '';
  switch (analysisType) {
    case 'IMAGE':
      return `Perform forensic image examination on "${evidenceTitle}". Describe visible scene elements, objects, possible physical damage or tool marks, visible text (OCR), and image quality limitations.${custom}`;
    case 'IMAGE_COMPARE':
      return `Compare the primary evidence image "${evidenceTitle}" against the reference/comparison image "${compareTitle || 'Secondary Image'}". List directly observed visual similarities, physical differences, environmental changes, and state uncertainties due to angle or lighting.${custom}`;
    case 'VIDEO':
      return `Examine the uploaded video recording "${evidenceTitle}". Summarize visible activities, identify key timestamps, detect visible objects and scene transitions, and build an event timeline. Note compression or frame-rate limitations. Do not claim real-time surveillance.${custom}`;
    case 'AUDIO':
      return `Analyze the audio recording "${evidenceTitle}". Provide an accurate transcript with approximate timestamps where clear, mark unclear/inaudible segments explicitly, summarize conversation content, and separate observed speech from AI interpretation. Do not claim speaker identity certainty.${custom}`;
    case 'DOCUMENT':
      return `Perform forensic document intelligence and OCR on "${evidenceTitle}". Extract all visible names, dates, addresses, invoice/reference numbers, and handwritten annotations. Identify any arithmetic, date, or structural inconsistencies for human review.${custom}`;
    case 'CRIME_SCENE':
      return `Perform crime scene documentation analysis on "${evidenceTitle}". Inventory spatial layout, entry/exit points, visible physical traces or damage, environmental conditions, and recommended follow-up documentation steps.${custom}`;
  }
}

export async function runGeminiSearchGrounding(params: {
  query: string;
  context?: string;
}): Promise<SearchGroundingOutput> {
  const ai = getGeminiClient();
  let modelUsed = 'gemini-4-hydrogen';
  const prompt = [
    'You are an OSINT and public-reference verification assistant supporting licensed forensic investigators.',
    'Use Google Search to retrieve up-to-date, verifiable public information for the query below.',
    'Keep facts strictly anchored to retrieved web sources, distinguish verified public facts from open questions, and avoid speculating about guilt or private individuals.',
    params.context ? `Investigation Reference Context: ${params.context}` : '',
    `Verification Query: ${params.query}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  let response: GenerateContentResponse;
  try {
    response = await withTransientRetry(() =>
      withTimeout(
        ai.models.generateContent({
          model: modelUsed,
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        }),
        AI_REQUEST_TIMEOUT_MS,
        'Google Search grounding'
      )
    );
  } catch (err) {
    if (isTransientAiError(err)) {
      modelUsed = 'gemini-3.1-flash-lite';
      try {
        response = await withTimeout(
          ai.models.generateContent({
            model: modelUsed,
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
          AI_REQUEST_TIMEOUT_MS,
          'Google Search grounding fallback'
        );
      } catch (fallbackErr) {
        throw new Error(formatAiServiceError(fallbackErr, modelUsed));
      }
    } else {
      throw new Error(formatAiServiceError(err, modelUsed));
    }
  }

  const summary = (response.text ?? '').trim();
  if (!summary) {
    throw new Error('Google Search grounding returned an empty response.');
  }

  const metadata = response.candidates?.[0]?.groundingMetadata;
  const sources = normalizeGroundingSources(metadata?.groundingChunks);
  const searchQueries = Array.isArray(metadata?.webSearchQueries)
    ? metadata.webSearchQueries.map((q) => String(q)).filter(Boolean)
    : [];

  return {
    modelUsed,
    summary,
    sources,
    searchQueries,
  };
}

export async function runGeminiForensicAnalysis(params: {
  analysisType: AnalysisType;
  evidenceTitle: string;
  mimeType: string;
  fileBuffer: Buffer;
  instructions: string;
  enableSearchGrounding?: boolean;
  compareFile?: { title: string; mimeType: string; buffer: Buffer } | null;
}): Promise<StructuredForensicOutput> {
  const ai = getGeminiClient();
  let transcriptPrefix = '';

  if (
    !params.mimeType.startsWith('text/') &&
    params.mimeType !== 'application/json' &&
    params.fileBuffer.byteLength > MAX_INLINE_MEDIA_BYTES
  ) {
    throw new Error(
      `Evidence file size (${Math.round(params.fileBuffer.byteLength / (1024 * 1024))} MB) exceeds the 20 MB inline AI examination limit.`
    );
  }

  // For audio analysis, first use gemini-3.5-transcribe for faithful speech-to-text if audio MIME
  if (params.analysisType === 'AUDIO' && params.mimeType.startsWith('audio/')) {
    try {
      const transcribeResp: GenerateContentResponse = await withTimeout(
        ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.fileBuffer.toString('base64'),
                },
              },
              { text: 'Transcribe all audible speech accurately, marking unclear segments as [inaudible].' },
            ],
          },
        }),
        30000,
        'Audio transcription'
      );
      if (transcribeResp.text) {
        transcriptPrefix = `\n\nPrimary Speech Transcription (gemini-3.5-transcribe):\n${transcribeResp.text}`;
      }
    } catch {
      // Fall through to multimodal gemini-4-hydrogen analysis if audio codec needs multimodal pass
    }
  }

  const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];

  if (params.mimeType.startsWith('text/') || params.mimeType === 'application/json') {
    const textContent = params.fileBuffer.toString('utf8').slice(0, 60000);
    parts.push({ text: `Document Content (${params.evidenceTitle}):\n${textContent}` });
  } else {
    parts.push({
      inlineData: {
        mimeType: params.mimeType,
        data: params.fileBuffer.toString('base64'),
      },
    });
  }

  if (params.compareFile) {
    if (params.compareFile.buffer.byteLength > MAX_INLINE_MEDIA_BYTES) {
      throw new Error('Comparison evidence image exceeds the 20 MB inline AI examination limit.');
    }
    parts.push({
      inlineData: {
        mimeType: params.compareFile.mimeType,
        data: params.compareFile.buffer.toString('base64'),
      },
    });
  }

  const prompt =
    buildPromptForAnalysisType(
      params.analysisType,
      params.evidenceTitle,
      params.instructions,
      params.compareFile?.title
    ) + transcriptPrefix;

  parts.push({ text: prompt });

  let modelUsed = 'gemini-4-hydrogen';
  let response: GenerateContentResponse;
  try {
    response = await withTransientRetry(() =>
      withTimeout(
        ai.models.generateContent({
          model: modelUsed,
          contents: { parts },
          config: {
            systemInstruction: FORENSIC_SYSTEM_INSTRUCTION,
            responseMimeType: 'application/json',
            responseSchema: FORENSIC_RESPONSE_SCHEMA,
          },
        }),
        AI_REQUEST_TIMEOUT_MS,
        'Gemini forensic analysis'
      )
    );
  } catch (err) {
    if (isTransientAiError(err)) {
      modelUsed = 'gemini-3.1-flash-lite';
      try {
        response = await withTimeout(
          ai.models.generateContent({
            model: modelUsed,
            contents: { parts },
            config: {
              systemInstruction: FORENSIC_SYSTEM_INSTRUCTION,
              responseMimeType: 'application/json',
              responseSchema: FORENSIC_RESPONSE_SCHEMA,
            },
          }),
          AI_REQUEST_TIMEOUT_MS,
          'Gemini forensic analysis fallback'
        );
      } catch (fallbackErr) {
        throw new Error(formatAiServiceError(fallbackErr, modelUsed));
      }
    } else {
      throw new Error(formatAiServiceError(err, modelUsed));
    }
  }

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty forensic analysis response.');
  }

  let parsed: Partial<StructuredForensicOutput>;
  try {
    parsed = JSON.parse(stripJsonCodeFences(rawText)) as Partial<StructuredForensicOutput>;
  } catch {
    throw new Error('Gemini returned malformed structured JSON output. Please retry the examination.');
  }
  const normalizedFindings: AnalysisFindingItem[] = Array.isArray(parsed.aiFindings)
    ? parsed.aiFindings.map((item) => ({
        category: String(item?.category ?? 'General Observation'),
        observation: String(item?.observation ?? ''),
        investigativeLead: String(item?.investigativeLead ?? ''),
        confidence:
          item?.confidence === 'HIGH' || item?.confidence === 'LOW' ? item.confidence : 'MEDIUM',
      }))
    : [];

  const baseOutput: StructuredForensicOutput = {
    modelUsed: transcriptPrefix ? `${modelUsed} + gemini-3.5-transcribe` : modelUsed,
    observedInformation: String(parsed.observedInformation ?? 'No direct observations recorded.'),
    aiFindings: normalizedFindings,
    potentiallyRelevantDetails: String(parsed.potentiallyRelevantDetails ?? 'None flagged.'),
    uncertaintiesLimitations: String(
      parsed.uncertaintiesLimitations ?? 'Standard digital media and framing limitations apply.'
    ),
    confidenceScore: sanitizeConfidenceScore(parsed.confidenceScore),
    confidenceExplanation: String(
      parsed.confidenceExplanation ?? 'Confidence reflects source clarity and available context.'
    ),
    extractedText: String(parsed.extractedText ?? transcriptPrefix ?? ''),
    timelineEvents: Array.isArray(parsed.timelineEvents) ? parsed.timelineEvents : [],
    generatedReportSummary: String(
      parsed.generatedReportSummary ??
        'AI-assisted preliminary forensic summary pending human analyst review.'
    ),
    groundingSummary: '',
    groundingSources: [],
  };

  if (params.enableSearchGrounding) {
    try {
      const groundingQuery = [
        `Verify public technical, regulatory, equipment, or commercial reference context relevant to forensic item "${params.evidenceTitle}".`,
        params.instructions ? `Analyst focus: ${params.instructions}` : '',
        `Key observed elements: ${baseOutput.observedInformation.slice(0, 500)}`,
        baseOutput.extractedText
          ? `Extracted identifiers/text snippet: ${baseOutput.extractedText.slice(0, 300)}`
          : '',
      ]
        .filter(Boolean)
        .join(' ');

      const grounded = await runGeminiSearchGrounding({ query: groundingQuery });
      baseOutput.groundingSummary = grounded.summary;
      baseOutput.groundingSources = grounded.sources;
      baseOutput.modelUsed = `${baseOutput.modelUsed} + googleSearch`;
    } catch (err) {
      baseOutput.groundingSummary = `Search grounding check skipped: ${formatAiServiceError(err, modelUsed)}`;
      baseOutput.groundingSources = [];
    }
  }

  return baseOutput;
}
