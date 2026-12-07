import Link from "next/link";
import { Icon } from "@/components/icons";
import { Logo } from "@/components/logo";

const POINTS = [
  { icon: "forum" as const, title: "One message, every participant", body: "Each enabled participant answers in the same conversation, in parallel." },
  { icon: "stars" as const, title: "Claude is the Headmaster", body: "Coordinates and synthesizes. Change its model any time; its role and history stay." },
  { icon: "shield" as const, title: "Honest connections", body: "Real provider APIs and MCP tools only. Simulated demo replies are always labelled." },
];

export default function Landing() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col justify-center gap-12 px-6 py-12">
      <Logo />
      <section className="flex max-w-2xl flex-col gap-8">
        <div className="flex flex-col gap-4">
          <h1 className="text-display font-semibold tracking-tight text-neutral-900">Your AI specialists, in one room.</h1>
          <p className="text-section font-normal text-neutral-600">
            Send one message. Claude, Perplexity, Gemini, ChatGPT and Muse each answer from their own role — side by side, with the
            provider and model shown on every reply.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/workspace" className="inline-flex h-12 items-center gap-2 rounded-input bg-brand-600 px-6 font-medium text-white hover:bg-brand-700">
            Enter workspace <Icon name="chevron_right" size={20} />
          </Link>
          <Link href="/participants" className="inline-flex h-12 items-center rounded-input bg-neutral-200/70 px-6 font-medium text-neutral-800 hover:bg-neutral-200">
            Connect providers
          </Link>
        </div>
      </section>
      <ul className="grid gap-4 sm:grid-cols-3">
        {POINTS.map((p) => (
          <li key={p.title} className="flex flex-col gap-4 rounded-tile bg-neutral-0 p-6">
            <span className="flex size-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
              <Icon name={p.icon} />
            </span>
            <div className="flex flex-col gap-1">
              <h2 className="text-body font-semibold">{p.title}</h2>
              <p className="text-support text-neutral-500">{p.body}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-support text-neutral-500">
        Starts in demo mode: simulated replies, no API spend. Paid provider requests stay off until you turn them on.
      </p>
    </main>
  );
}
