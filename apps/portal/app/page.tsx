import { LegalFooter } from "@/components/LegalFooter";

export default function Home() {
  return (
    <>
      <main id="main" className="pb-container" style={{ maxWidth: 520, paddingTop: 72 }}>
        <h1>Looking for your portal?</h1>
        <p>
          Use the link in the email from the organization you work with. It takes you straight to
          their sign-in page.
        </p>
      </main>
      <LegalFooter />
    </>
  );
}
