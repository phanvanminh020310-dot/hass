import { DocPage } from "../../../../features/documents/doc-page";
import { SLUG_TO_DOCTYPE } from "../../../../lib/types";

export default async function DocumentPage({ params }: { params: Promise<{ doctype: string; id: string }> }) {
  const { doctype, id } = await params;
  return <DocPage doctype={SLUG_TO_DOCTYPE[doctype] ?? doctype} id={id} />;
}
