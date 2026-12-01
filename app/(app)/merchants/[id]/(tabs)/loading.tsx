import { TabSkeleton } from "@/components/page-skeleton";

// Below the tabs layout, so switching tabs keeps the merchant header and the
// tab strip on screen and swaps only the body.
export default function Loading() {
  return <TabSkeleton />;
}
