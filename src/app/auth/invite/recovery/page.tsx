import { InvitationPage, type InviteProps } from "../invitation-page";

export default function RecoveryInvitePage(props: InviteProps) {
  return <InvitationPage {...props} flow="recovery" />;
}
