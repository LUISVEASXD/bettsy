export interface EventInfo {
  venue: string;
  city: string;
  mapsUrl: string;
  mapEmbedUrl?: string;
  lat: number;
  lng: number;
  startISO: string;
  endISO: string;
  dateLabel: string;
  timeLabel: string;
}

export interface RsvpInfo {
  whatsapp: string;
  placeholder: boolean;
  messageTemplate: string;
}

export interface ArticleInfo {
  headline: string;
  dek: string;
  byline: string;
  paragraphs: string[];
  pullQuote: string;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  answer: number;
}

export interface QuizResultTier {
  min: number;
  max: number;
  label: string;
  message: string;
}

export interface QuizData {
  title: string;
  subtitle: string;
  questions: QuizQuestion[];
  results: QuizResultTier[];
}

export interface PhotoMeta {
  slug: string;
  source: string;
  alt: string;
  caption: string;
  cropBottom?: number;
}

export interface EventContent {
  name: string;
  edition: string;
  event: EventInfo;
  rsvp: RsvpInfo;
  article: ArticleInfo;
  quiz: QuizData;
  photos: PhotoMeta[];
}

export interface ImageManifestEntry {
  width: number;
  height: number;
  color: string;
  widths: number[];
  fallbackExt: 'jpg' | 'png';
  alpha: boolean;
}

export type ImageManifest = Record<string, ImageManifestEntry>;
