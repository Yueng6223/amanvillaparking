import { InvitationPage, type InviteProps } from "./invitation-page";

export default function InvitePage(props: InviteProps) {
  return <InvitationPage {...props} flow="invite" />;
}
