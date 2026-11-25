/** Loose shape for nested blobs of the dataset (research notes, observations) that the pages only read. */
export type Loose = Record<string, any>;

export interface DeveloperRep {
  score: number;
  grade: string;
  data?: string;
  flags?: string[];
  components?: Record<string, number>;
  research?: Loose;
}

export interface Source { name: string; url: string; checked?: string | null }

/** One project of data/projects.json plus the fields data.ts derives for the UI (color, _search). */
export interface Project {
  id: string;
  title: string;
  title_am: string | null;
  title_ru: string | null;
  developer: string | null;
  developer_group: string;
  developer_inferred?: boolean;
  developer_rep?: DeveloperRep;
  developer_website?: string | null;
  developer_about?: string | null;
  region: string;
  district: string;
  address: string;
  address_am?: string | null;
  sales_address?: string | null;
  lat: number;
  lng: number;
  geo_precision?: string;
  location_note?: string;
  location_check?: Loose;
  completion: string | null;
  completion_text?: string | null;
  completion_year: number | null;
  floors?: string | null;
  start?: string | null;
  phones?: string[];
  email?: string | null;
  website?: string | null;
  social?: Record<string, string>;
  working_hours?: Loose[];
  images: string[];
  videos?: string[];
  description?: string | null;
  description_site?: string | null;
  popularity: number | null;
  price_updated?: string | null;
  income_tax_refund?: boolean;
  kind: string;
  currency_raw?: string | null;
  usd_m2_min: number | null;
  usd_m2_max?: number | null;
  amd_m2_min: number | null;
  amd_m2_max?: number | null;
  usd_from: number | null;
  amd_from: number | null;
  min_area_m2?: number | null;
  sold_out?: boolean;
  prices_by_floor?: Loose[];
  prices_by_rooms?: Loose[];
  price_obs?: Loose[];
  price_verification?: Loose;
  price_confidence?: string;
  sources?: Source[];
  contacts_via_developer?: boolean;
  stage: string;
  stage_estimated?: boolean;
  stage_check?: Loose;
  progress_pct?: number | null;
  info_missing?: string[];
  info_score: number;
  bench_usd_m2: number | null;
  bench_scope: string | null;
  bench_n: number | null;
  discount_pct: number | null;
  last_known_usd_m2?: number;
  last_known_amd_m2?: number;
  unverified?: { reference?: string } | null;
  elevation_m?: number;
  color: string;
  _search: string;
}

export interface Meta {
  generated: string;
  amd_per_usd: number;
  [key: string]: unknown;
}

export interface DeveloperInfo { name: string; color: string; count: number; inferred: boolean }
