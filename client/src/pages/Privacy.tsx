import { LegalPage } from "@/components/LegalPage";
import { AI_PROVIDERS, PRIVACY_CONTACT_EMAIL, LEGAL_LAST_UPDATED } from "@shared/legal";

export default function Privacy() {
  return (
    <LegalPage title="Privacy Policy" updated={LEGAL_LAST_UPDATED}>
      <p>
        GRACE Talk helps Christians practice sharing their faith by talking with AI personas.
        This page explains what we collect, who it is shared with, how long we keep it, and how to delete it.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Account details:</strong> your email address, your first and last name if you give them, and your password (stored only in scrambled, hashed form).</li>
        <li><strong>Practice conversations:</strong> the messages you type, the text of your voice calls, and the persona's replies.</li>
        <li><strong>Coaching and progress:</strong> your feedback reports, scores, levels and practice statistics.</li>
        <li><strong>Custom personas:</strong> the names and descriptions you write for your own practice personas.</li>
        <li><strong>Feedback you send us:</strong> any testimonial or feedback message you submit.</li>
        <li><strong>Technical information:</strong> a sign-in cookie that keeps you logged in, a note on your device that you agreed to the AI notice, and basic server logs (such as IP address and time of a request) used to keep the service running and prevent abuse.</li>
      </ul>
      <p>
        If you use the free demo without an account, we do not save your demo conversation.
        Your messages are still sent to the AI companies below so the persona can reply.
      </p>

      <h2>Who your messages and voice are sent to</h2>
      <p>GRACE Talk uses outside companies to create the persona's replies:</p>
      <ul>
        <li><strong>{AI_PROVIDERS.text}</strong> receives your typed messages and conversation history to write replies, coaching feedback and suggested responses.</li>
        <li><strong>{AI_PROVIDERS.voice}</strong> receives your voice during voice calls to understand you and speak the persona's replies.</li>
        <li><strong>{AI_PROVIDERS.voiceTransport}</strong> carries the live audio of voice calls between your device and the AI voice.</li>
      </ul>
      <p>
        These companies process your messages under their own privacy terms and may keep them for a limited time
        (for example, for abuse monitoring). We do not sell your information, and we do not share it for advertising.
      </p>
      <p>
        We also use <strong>Railway</strong> to host the app and its database, and an email service to send password-reset emails.
        When paid plans are offered, payments will be handled by <strong>Stripe</strong>; we never see or store your full card number.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account, conversations, feedback and progress are kept while your account is open, so you can review your history.</li>
        <li>When you delete a conversation, it is removed from our database right away.</li>
        <li>When you delete your account, your account, conversations, feedback, custom personas and statistics are permanently deleted right away.</li>
        <li>Password-reset links expire after 1 hour.</li>
        <li>Server logs are kept only as long as our hosting provider keeps them, usually a few weeks.</li>
      </ul>

      <h2>How to delete your information</h2>
      <p>
        Signed in, open the menu and choose <strong>Delete my account</strong>. You'll be asked to confirm,
        and then everything listed above is permanently deleted. You can also delete single conversations,
        or all of them, from your History page.
      </p>
      <p>
        If you can't sign in, email us at <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>{PRIVACY_CONTACT_EMAIL}</a> from
        the email address on your account and we'll delete it for you.
      </p>

      <h2>Please protect other people's privacy</h2>
      <p>
        When you create a custom persona, please don't include private details such as full names, addresses or
        health information about real people.
      </p>

      <h2>Children</h2>
      <p>GRACE Talk is meant for adults and teens 13 and older. It is not directed to children under 13.</p>

      <h2>Changes</h2>
      <p>If we change this policy, we'll update the date at the top of this page.</p>

      <h2>Contact</h2>
      <p>Questions? Email <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>{PRIVACY_CONTACT_EMAIL}</a>.</p>
    </LegalPage>
  );
}
