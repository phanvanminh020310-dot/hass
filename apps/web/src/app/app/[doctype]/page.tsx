import { ListPage } from "../../../features/documents/list-page";
import { SLUG_TO_DOCTYPE } from "../../../lib/types";

export default async function DoctypeListPage({ params }: { params: Promise<{ doctype: string }> }) {
  const { doctype } = await params;
  return <ListPage doctype={SLUG_TO_DOCTYPE[doctype] ?? doctype} />;
}
