/** The client gives the focus back after an update. The user did not do it. */
import { ClientPage } from "./helpers/edit-page";

it("sends no action when the client gives the focus back", async () => {
  const page = await ClientPage.open({ note: "", title: "a", day: "", done: false, color: null, tags: [] });
  const sent: string[] = [];
  page.client.send = (message: any) => void sent.push(message.action);
  const show = (tag: string) => page.client.updateDOM(page.wrapper, { s: [`<`, ` id="box"><input id="q" name="q" lvt-on:focus="foc"></`, `>`], 0: tag, 1: tag });
  show("div");
  const first = page.wrapper.querySelector<HTMLInputElement>("#q")!;
  first.focus();
  expect(sent).toEqual(["foc"]);
  const focused = jest.spyOn(first, "focus");
  show("section");
  const second = page.wrapper.querySelector<HTMLInputElement>("#q")!;
  // The focus moved away with the old element, and the client gave it back.
  expect(focused).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(second);
  expect(sent).toEqual(["foc"]);
  page.destroy();
});
