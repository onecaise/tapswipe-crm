import { PageSkeleton } from "@/components/page-skeleton";

// The fallback every CRM route shows on a click until its own content streams
// in; why it exists is in components/page-skeleton.tsx.
export default function Loading() {
  return <PageSkeleton />;
}
