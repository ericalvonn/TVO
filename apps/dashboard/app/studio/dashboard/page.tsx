import { redirect } from "next/navigation";

/** The studio's numbers are on its home page now; older links still work. */
export default function Page() {
  redirect("/studio");
}
