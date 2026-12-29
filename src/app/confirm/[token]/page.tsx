import type { Metadata } from "next";
import { findConfirmation } from "../../../core/requester";
import { answerAction } from "./actions";

export const metadata: Metadata = { title: "Did you write this?", robots: "noindex", referrer: "no-referrer" };

/** Email scanners open links, so opening this page changes nothing. Only the buttons do. */
export default async function Confirm({ params }: PageProps<"/confirm/[token]">) {
  const { token } = await params;
  const question = await findConfirmation(token);
  const text = !question ? "This question is no longer open. If you still need help, write to IT again."
    : question.answer === "yes" ? question.paramsHash ? "Thank you. We now ask the people who must approve it." : "Thank you. We are working on your request."
    : question.answer === "no" ? "Thank you for telling us. Nothing was done, and IT will look into it." : null;
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">{text ? "Your request" : question!.access ? "Do you want this access?" : "Did you write this?"}</h1>
      {text ? <p role="status">{text}</p> : (
        <>
          {question!.access ? <p className="whitespace-pre-wrap wrap-anywhere">{question!.access}</p> : <p className="wrap-anywhere">{question!.subject}</p>}
          <form className="flex flex-wrap gap-3">
            <button className="button" formAction={answerAction.bind(null, token, true)}>{question!.access ? "Yes, ask for approval" : "Yes, I wrote this"}</button>
            <button className="button-quiet" formAction={answerAction.bind(null, token, false)}>No, this was not me</button>
          </form>
        </>
      )}
    </main>
  );
}
