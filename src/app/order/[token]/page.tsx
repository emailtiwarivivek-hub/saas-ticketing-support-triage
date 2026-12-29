import type { Metadata } from "next";
import { findOrderQuestion } from "../../../core/shopper";
import { answerAction } from "./actions";

export const metadata: Metadata = { title: "Did you ask about this order?", robots: "noindex", referrer: "no-referrer" };

/** Email scanners open links, so opening this page changes nothing. Only the buttons do. */
export default async function OrderQuestion({ params }: PageProps<"/order/[token]">) {
  const { token } = await params;
  const question = await findOrderQuestion(token);
  const text = !question ? "This question is no longer open. If you still need help, write to the shop again."
    : question.answer === "yes" ? "Thank you. We are looking into your order and will reply by email."
    : question.answer === "no" ? "Thank you for telling us. Nothing about your order was shared." : null;
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">{text ? "Your order" : "Did you ask about this order?"}</h1>
      {text ? <p role="status">{text}</p> : (
        <>
          <p className="wrap-anywhere">Someone who writes from <strong>{question!.askedBy}</strong> asked about order <strong>{question!.orderName}</strong>.</p>
          <p>Say yes only if that address is yours. Whoever uses it can then be told about the order, and can ask for a return or refund.</p>
          <form className="flex flex-wrap gap-3">
            <button className="button" formAction={answerAction.bind(null, token, true)}>Yes, this was me</button>
            <button className="button-quiet" formAction={answerAction.bind(null, token, false)}>No, this was not me</button>
          </form>
        </>
      )}
    </main>
  );
}
