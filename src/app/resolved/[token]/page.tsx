import type { Metadata } from "next";
import { findQuestion } from "../../../core/confirm";
import { answerAction } from "./actions";

export const metadata: Metadata = { title: "Did this solve your problem?", robots: "noindex", referrer: "no-referrer" };

/** Email scanners open links, so opening this page changes nothing. Only the buttons do. */
export default async function Resolved({ params }: PageProps<"/resolved/[token]">) {
  const { token } = await params;
  const question = await findQuestion(token);
  const text = !question ? "This question is no longer open. If you still need help, reply to our last email."
    : question.state === "confirmed" ? "Thank you. We are glad it is solved."
    : question.state === "reopened" ? "Thank you for telling us. We have opened your request again. Reply to our last email to add details." : null;
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">{text ? "Your request" : "Did this solve your problem?"}</h1>
      {question && <p className="wrap-anywhere">{question.subject}</p>}
      {text ? <p role="status">{text}</p> : null}
      {question && question.state !== "reopened" && (
        <form className="flex gap-3">
          {question.state !== "confirmed" && <button className="button" formAction={answerAction.bind(null, token, true)}>Yes, it is solved</button>}
          <button className="button-quiet" formAction={answerAction.bind(null, token, false)}>No, I still need help</button>
        </form>
      )}
    </main>
  );
}
