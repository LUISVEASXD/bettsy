export interface EventInfo {
  venue: string;
  city: string;
  mapsUrl: string;
  lat: number;
  lng: number;
  startISO: string;
  endISO: string;
  dateLabel: string;
  timeLabel: string;
  dressCode: string;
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
  readTime: string;
  paragraphs: string[];
  pullQuote: string;
}

export interface TimelineItem {
  step: string;
  time: string;
  title: string;
  detail: string;
  todo?: boolean;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  answer: number;
  todo?: boolean;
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
}

export interface EventContent {
  name: string;
  edition: string;
  event: EventInfo;
  rsvp: RsvpInfo;
  article: ArticleInfo;
  timeline: TimelineItem[];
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
