import type { Metadata } from 'next'
import AdminGate from '../AdminGate'

// /admin/saffronisle_review: the same admin sign-in, opening on drafts to
// review. Links to a draft (?draft=<n>) land here.
export const metadata: Metadata = {
  title: 'Review drafts',
  robots: { index: false, follow: false },
}

export default function SaffronisleReviewPage() {
  return <AdminGate initialTab="review" />
}
