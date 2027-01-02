import { LegalFooter } from "@/components/LegalFooter";
import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <main id="main" className="pb-container" style={{ paddingTop: 72 }}>
        <h1>We couldn&apos;t find that page</h1>
        <p>
          <Link href="/">Go to my workspace</Link>
        </p>
      </main>
      <LegalFooter />
    </>
  );
}
