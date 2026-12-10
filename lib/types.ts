export interface ArticleFrontmatter {
  title: string
  /**
   * Overrides the <title> tag and OpenGraph title. The on-page heading always
   * uses `title` — this exists so a search result can read differently from the
   * article itself, which is usually longer and more keyword-led.
   */
  metaTitle?: string
  description: string
  /**
   * Overrides the search and social description. `description` keeps its other
   * job — the standfirst under the headline and the text on article cards — so
   * this exists for when the snippet a searcher should read is not the sentence
   * that opens the article.
   */
  metaDescription?: string
  date: string
  lastUpdated?: string
  category: string
  tags?: string[]
  author: string
  authorBio?: string
  coverImage: string
  coverAlt: string
  /** Who took the cover photo, shown under it, e.g. "Clément Bonnet on Unsplash". */
  coverCredit?: string
  /** Link for the credit: the photo's page on Unsplash, Pexels, etc. */
  coverCreditUrl?: string
  /** The date the facts were last checked against their sources (YYYY-MM-DD). */
  lastVerified?: string
  /** Where the facts come from, listed at the end of the article. */
  sources?: ArticleSource[]
  city?: 'dublin' | 'cork' | 'galway' | 'limerick' | 'all'
  featured?: boolean
  readTime?: number
  affiliate?: boolean
  sponsored?: boolean
}

export interface ArticleSource {
  url: string
  title?: string
}

export interface ArticleMeta extends ArticleFrontmatter {
  slug: string
  readTime: number
}

export interface Article extends ArticleMeta {
  content: string
}
