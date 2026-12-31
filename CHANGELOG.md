# Changelog

All notable changes to @livetemplate/client will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **A link shows its page sooner.** Chrome and Edge now fetch the page when the mouse button goes down, about 0.1 seconds before the click. A link to a slow page shows "Loading" at once, if its `Mount` calls `Async`.
  - `Mount` can now run for a page that nobody opens, for example after a scroll on a phone that starts on a link. A link must not change data. Use a form with `method="post"`.
  - The browser does not fetch a link with `rel="nofollow"`, `download`, `target`, `data-confirm`, `onclick` or `lvt-nav:no-intercept`. It also leaves out an address with `logout`, `signout`, `log-out` or `sign-out`. **If your app signs out with a different link, such as `/bye`, add `rel="nofollow"` to it.**
  - A fetched page is only for the click that ends the press. After each other end, for example a scroll, Ctrl and a click, or Back, the browser forgets it. After an action of the page, the client also opens a new page.
  - If your own handler signs a user in or out, send the header `Clear-Site-Data: "prefetchCache"`. The browser then forgets such pages in all tabs. `ctx.EndSession()` over HTTP and `CookieAuthenticator` send it.
  - Core refuses the fetch for a page with stored fields (`lvt:"persist"`) or a flash, and for a page that sets a cookie. The browser loads such a page at the click.
  - If the fetched page is good, the server gets no request at the click. Code that counts page views and leaves out `Sec-Purpose: prefetch` then misses these clicks. The fetch has the header `Sec-Speculation-Tags: "lvt"`, so count it with this header. Chrome and Edge send the header from version 136 on.
  - The client adds a `<script type="speculationrules">` to the head. In chromedp, `WaitVisible("ul")` without `ByQuery` also searches text, finds this script and waits until its limit. Write `WaitVisible("ul", chromedp.ByQuery)`.
  - A Content Security Policy without a nonce stops this, and the browser writes one error to its console for each page. The links work as before. To permit it, add `'inline-speculation-rules'` to `script-src`.
  - A click on a link to a different path is a click of plain HTML now. A label or a submit button inside a link does its own work and does not open the link. `<base target>` applies, and a question of `beforeunload` or `data-confirm` shows.
- **A click right after a phone or a laptop wakes up is not lost.** It waits until the client has a new transport, and then it goes over HTTP, while the WebSocket opens. Before, a click in the first moment got an error.
- **If the first request without a WebSocket fails, a page with "Loading" does not stay.** The client asks again after 1, 2 and 4 seconds, and then with longer pauses of at most 30 seconds. The page and the typed text stay until a good answer. The browser loads the page again for an error that stays: a 4xx at once, and a 500 after the third try. A 502, 503 or 504 gets five tries, which is about half a minute. This is only for a page whose `Mount` calls `Async`, in a core that supports it.
- **After a sign-out in one tab, the other tabs load again.** Core closes them with the code 4001 if an action calls `ctx.EndSession()`. The client waits one second, because the browser must first get the answer of the sign-out. Then it loads the address of the page again with GET. So the page shows no data of the user who signed out, also not in a field with the cursor. Text that the user typed there, but did not send, is gone.
  - A tab that slept or had no network at the sign-out does the same when it wakes. Core refuses it, with the code 4001 or with the status 410 and the header `X-Lvt-Ended`. The client then empties the page at once. It drops the saves that wait, the chosen files and the events with `lvt-mod:debounce`.
  - The page that signs out itself stays. The client drops the typed text and the chosen files there.
  - It never sends a form again, and it does not stop a page load that already runs.
  - An app inside a page that it does not own, with `embedded: true`, empties itself and connects again. It does not load that page.
  - Older clients connect again after up to 20 seconds, or at the next click. Then a field with the cursor can keep its text.
  - `lvt:disconnected` and `onDisconnect` come as after each other close. All other close codes work as before, also 4000 of `LiveHandler.Close`.

### Security

- **The value of a `data-lvt-redact` field no longer shows for the next person.** The client kept it in `localStorage`, for all tabs and without an end. So the next person at the same browser saw it, also in a new tab.
  - Now it is in `sessionStorage`. It goes away when the tab closes, and after `ctx.EndSession()` in a core that supports it.
  - A second tab no longer shows the value, and the user must type it there again. It stays after a reload.
  - At the start, the client removes the values that an older client left in `localStorage`.
  - After a sign-out without `ctx.EndSession()`, the value stays until the tab closes.

### Fixed

- **Back from memory shows nothing of a user who signed out.** Without a WebSocket, the page that the browser kept stayed as it was. The client now asks the server at once, also with a WebSocket, and the page loads again.
- **A Direct upload arrives also if the connection breaks during it.** The storage had the file, but the server did not hear about it if the WebSocket closed and opened again. Now the client ends such an upload over HTTP. It needs a core of the same release.
  - The client sends back an encrypted text that core gave it at the start, in place of the address, the type and the size. So with a new core and an older client, a Direct upload without a WebSocket gives "upload the file again".
- **A button with `lvt-form:disable-with` keeps the text that the server wrote while it waited.** After the answer, the client put the old text back. So a button "Pay (2)" showed "Pay (1)". It keeps this text also if it is the same as the one of `lvt-form:disable-with`.
- **Without a WebSocket, a dragged row stays where the user put it if the server accepts the drag.** This is also so if the action changes nothing on the page and core sends the full page. The client then changes nothing, as after an answer without a change.
- **A button with an icon and `lvt-form:disable-with` has its icon again after the wait.** The client gave only the text back.
- **The title of the tab changes also if a form on the page has the name `title`.**
- A script can set an `lvt-` attribute on an element with `lvt-ignore` that is in the page already. The client finds it at the next update. Before, it found such an attribute only at the first update.
- **A client that ends leaves nothing in the page.** After `disconnect()`, a click on a link or Back still ran its code.
- **`lvt-el:toggleClass:on:success` runs one time.** After a link to another page of the app, or with two apps on one page, it ran two times and so changed nothing. This applies to each `lvt-el:` with a state of an action.
- **In an `lvt-focus-trap` inside another one, Tab stays in the inner one.** It left the inner one, because the outer one won.
- **`lvt-el:reset` on `success`, `done` or `error` keeps what the user typed after the send.** It also keeps it in a second form that the attribute resets. This is the rule of a successful form. A reset on a click or on a different DOM event removes all text, as before.
- **A form with a file uses the data of its open page.** The client sends such a form over HTTP, also if the page has a WebSocket. It now also sends the name of the page and the number of the action. So core runs the action on this page, and its answer has only what changed. Before, the action ran on a new page, and the next click could write old values over its change. It needs the core release that knows `X-Lvt-Page`. With an older core, all works as before.
  - The client sends `lvt-page` in the address of the WebSocket and of the JSON request for the first page. A `POST` has the header `X-Lvt-Page`, and with a WebSocket also `X-Lvt-N`. A request to a different origin does not have them.
  - Middleware can check a signature over the whole query, and then it refuses an address with `lvt-page`. The client then tries the same address one time without it, and the page works as with an older client. It does this only while core gave the page no id, so a usual page makes no more requests than before.
  - If an action over HTTP redirects to a different origin, the browser sends `X-Lvt-Page` there too. An origin that already allows the address of your app must now also allow this header.
  - The WebSocket gets a short message at the place of the update, so the client shows the answer and all other updates in the sequence of the server. An update for a different part of the page does not wait. The text of an error also shows if the WebSocket is dead.
  - If the request breaks, the client asks the server if the action arrived. Then the WebSocket brings the update, and if not, the form gets an error. If one of the two connections brings nothing for 1 or 2 seconds, the client asks for the full page over the other one.
  - If the WebSocket breaks and opens again while the form runs, the new one shows what the form changed.
  - After `ctx.Redirect` to a different page, the client first fires `lvt:success`, if the method worked. Then it loads this page one time, so it still shows its flash. It reads the address from the header `X-Lvt-Location` or from the body, because a proxy can take the header away. After a redirect to a new query of its own page, the client shows the page and changes the address, without a new load. The new core is necessary for both.
- **Without a WebSocket, a list keeps its order.** If the answers of a form and of a click came in the wrong order, the page could show the older list. The client now also uses the number of core for the answers of forms.
- **A form ends if the page cannot show its answer.** With core v0.39.12, the answer to a form with a file can change a row that the page does not have. The form then waited for the full page of the WebSocket. If the WebSocket was dead, the user saw no error text. Now the form ends after 1 second and shows the texts of the answer.
- **A named button in `<form method="dialog">` needs no Go method.** The next core gives an error for an action without a method. Such a button only closes its dialog, for example `<button name="cancel">`. So the client now says in its message that the form is one of a dialog, with `dialog: true`. Core then gives no error, and the page keeps the errors that it has. The console names the button. This is also true for a button with `formmethod="dialog"`, and for each form with `method="dialog"` that has a name of its own.
  - A form with a chosen file has the header `X-Lvt-Dialog`. A request to a different origin does not have it, so the page there shows the error.
- **A click or a submit that a script of the page cancelled sends nothing.** After `event.preventDefault()`, or `return false` in `onclick` or `onsubmit`, the client still sent the action. So the answer No in `onclick="return confirm('Delete?')"` deleted the record, if the button was outside a form. Now the client sends no action, starts no upload, locks no form and follows no link. It also does not run the `command` of a button, and the address stays. A listener of `document` counts also if the page added it after the client started. A listener of `window` counts only in the capture phase. The listeners of the page for `click` and `submit` on `document` now always run before the client, so one that empties a field empties it before the client reads the form. Keys, drags and other events send as before.
  - **If your page cancels a click and still needs the action, change it.** Three repairs:
    - The script only stops a jump, for example on `<a href="#" lvt-on:click="save">`: remove the `preventDefault()`. The client stops the jump itself. Or use a `<button>`.
    - The script asks first, for example in a dialog of the page: after Yes, call `form.requestSubmit(button)` with the button that the user clicked (`event.submitter`), and let this submit pass.
    - The script must cancel for a different reason: send the action from it, with `liveTemplateClient.send({ action: "save", data: { id: 7 } })`.
  - **If a listener on `document` reads `event.defaultPrevented` to see that the client took the event, move it to `window`.** On `document`, it now runs before the client and reads `false`. For example, a loading screen for page loads would then also start for an action, and stay. This works: `window.addEventListener("submit", (e) => { if (!e.defaultPrevented) showLoading(); })`.
  - **If a listener on `document` disables the clicked button, do it later.** A disabled button outside a form sends no action, and the browser also does not submit a form with a disabled button. Disable it in a `setTimeout`.
  - **If a listener on `document` calls `stopImmediatePropagation()`, use `stopPropagation()`.** The first one now always stops the client too. Then `data-confirm` does not ask, and the browser posts the form or follows the link.
- **An action is not lost if a script of the page removes or replaces the clicked element first.** For example, a listener closes the menu around the button. Or it puts "Please wait" in the place of the icon. The browser still does not submit a form whose submit button is gone.
- **Ctrl, Cmd, Shift or Alt with a click on a link does what the browser does.** The client opened the link in the same tab. Now Ctrl or Cmd opens a new tab.
- **A question of the browser does not use up `lvt-mod:throttle`.** An open `confirm()` stops the timers of the page. So a click after a long answer was lost, although the time of the throttle was over.
- **Use a core of the same release with these changes for files.** An older core sends no answer when it refuses some choices of files, for example when `WithActionGuard` refuses the upload. If the next choice then has a file with the same name, the client can send the refused file in its place.
- **A file does not go into a different row.** An update can put a file input into a row with a different key. If the input itself did not change, it kept its file, so the file of one record was in the row of a different one. Now the input is empty.
  - A script that selects a file must send a `change` event, as the browser does. Without it, the client does not see the file, and the file stays as before.
  - **All else is as before.** An update that changes an attribute of a file input empties it. This applies to `class` and `aria-invalid` too, so after a refused form the user can have to select the file again. An update that only shows why the server refused an upload keeps the files.
  - **As before, an input without a `name` is empty after a new element comes in front of it**, for example an error text. With a `name`, it keeps its file.
  - If a form goes away, its file does not go to the next form any more. This occurred with an input that has `lvt-upload` and no `name`.
  - **As before, an input that does not change keeps its file, also if its form now shows a different record.** To empty it, put the record into its `id`, for example `id="photo-{{.ID}}"`.
- **A success empties a file input, also when the update makes its form again.** The input kept its file if it had the same `name` in the new form.
- **After a refused or failed upload, the user can choose the same file again.** The input still showed the file that did not arrive. A browser then reports no change when the user chooses that file again, so nothing started. Now the client takes this file out of the input. Other files of the input stay. If the user chose too many files, all of them go, because none was uploaded. One case remains: with `MaxEntries: 1`, the server still counts a file whose transfer failed, and refuses the next one.
- **A text field can become a file input with the same name.** The client copied the typed text into the file input. The browser does not allow this, so the page did not update.
- **A form can have a field with any name, for example `id`, `title` or `parentElement`.** Such a field hides the member of the form with the same name. So an update could lose the cursor, or a form could stay locked. With `parentElement`, a click in the form could stop the page for good. With `matches`, the page did not update.
- **A submit sends the files of all inputs of its form.** An input outside the form with `form="..."` was left out. An input inside the form that belongs to a different form was counted. This applies to usual file inputs and to `lvt-upload`.
- **A submit sends only the files that its form shows.** With `AutoUpload: false`, a file that the user had replaced went too. So did the file of a different form with the same `lvt-upload` value, and a file that an update had taken out of the input.
- **Each answer of the server goes to its own files.** If the user chose a file in two inputs with one `lvt-upload` value, or chose again before the server answered, the first file did not upload. The same happened to the first of two files with one name. The end of an upload now takes only its own file out of its input. Before, it emptied each input with this value.
- **If the connection closes before an upload starts, `onError` tells it.** The file also goes out of the input, so the user can choose it again. Before, nothing happened.
- **An update that empties a file input also stops its upload, if it did not start yet.** The input can be for a different record then. An upload that runs goes on. If a stopped upload was automatic, the page gets `lvt:upload:error`. If a reset or a script of the page empties the input, an automatic upload also goes on.
- **A submit does not start an upload that already runs.** The same file went a second time if the upload had no progress yet. So in the mode Proxied, `OnUpload` ran two times for one file.
- **The client starts a file one time.** A browser can report one choice of files two times. And with `multiple`, a new choice can contain a file of the choice before. The client then started this file again. So it arrived two times, or `MaxEntries` refused it.
- **A file of an input that is gone does not stop the next file.** For example, the user chose a file in a dialog and closed it without a submit. With `AutoUpload: false` and `MaxEntries: 1`, the server then refused each file for the next record. Now the next choice frees the place.
- **`OnUpload` gets the fields of a `<fieldset>`.** With `AutoUpload: false`, the client locked the form before it started the upload. So a field with `lvt-upload-with` in the `<fieldset>` did not arrive, for example the `id` of the record.
- **An upload that the app refuses fires `lvt:upload:error`.** If `OnUpload` or `Upload<Field>Complete` returned an error to a request over HTTP, the page fired `lvt:upload:complete`. Now the event has the error text of the field. The page shows the update as before.
- **A click in a list that the server sorts is not lost.** If the server sorted the list while the button of the mouse was down, the row moved away, and the click did nothing. The rows now keep their order until the click, also for a touch. New texts, new rows and removed rows show at once.
- **A sort keeps a row with an empty key.** The page kept the row, but the client's tree lost it, so a later update removed it from the page.
- **A second list with the same keys does not take a row of the first.** When an empty list got a row whose key another list on the page has, the row moved there, and the other list lost it.
- **Old elements go when a row moves into the list before it.** What stood after the row stayed on the page. The client now sees this and compares the page again. A listener for `lvt:before-update` is still asked one time for an update.
- **A form opens when its request fails.** Without a WebSocket, a form stayed locked after an error of the server or the network. It now opens and keeps its text, and `lvt:done` and `lvt:error` fire with the error `_general`. A failed request of another element opens no form.
- **A redirect to another page opens that page.** Without a WebSocket, or from a form with a file, an action can redirect to another page, such as a login page. The client read this page as an update of the open page. It now goes to the page.
- **A form without a WebSocket waits for its own answer.** The form opened when a connection dropped or came back, or when another message arrived, although its request still ran. A user could then send it two times, and the app got no `lvt:success`.
- **A form opens when the server refuses an action.** An older core refuses with `tree: null`, for example when the user clicks too frequently. The client then stopped with an error, and the form stayed locked.
- **A change from another person does not hide the loading bar.** With `data-lvt-loading-debounce-ms`, each update hid the bar. Now only the reply to an action hides it.
- **A tab that comes back keeps the focus and loads more rows.** After a hidden tab connected again, an update that made a text field new lost its focus and selection. A list with infinite scroll loaded no more rows.
- **A cancelled upload is no update of the page.** Its reply fired `lvt:updated`.
- **An HTTP answer is read as a message of the WebSocket.** Now an error of the server in an HTTP answer fires `lvt:error`. An upload over HTTP that the server answers with an error now fails.
- **An update changes the attributes of `<html>` and `<body>`.** Core sends them when the tag has an action. The client changes only what the server changed, so a class that a script added stays.
- **The page is right again after an update that failed.** After an error in an update, a part of the page could stay old without a sign, and a form could stay locked. The client now asks core for the full page one time, and the forms then open with their own results. If this fails too, `lvt:error` fires on the element with `data-lvt-id`, with the code `update_failed`. The full page needs the core release that knows `__full__`. With an older core, the client fires the error.
- **A change that does not fit the page is an error.** The client left out a change to a list or a row that it does not have, and the page stayed wrong. It now asks for the full page.
- **A small change beside a large list with forms is quick.** With 10,000 rows, each with a form, and a script that reads the forms, such a change took 14 seconds in Chrome. It now takes 0.2 seconds.
- **A change that adds an element to a long page is quicker.** After such a change, the client read each element of the page to look for `lvt-*` attributes. It now reads only the elements that are new, also those that a script added, and those that got a new `lvt-*` attribute. With 10,000 rows, each with a form, in an app that has `Change()`, a change that adds one element took 0.7 seconds in Chrome. It now takes 0.2 seconds.
- **Each action on a long page starts quicker.** When an action started and when it ended, the client read each element of the page to look for `lvt-el:` attributes. The browser now finds them. With 10,000 rows, each with a form, one such look took 0.2 seconds in Chrome. It now takes 0.04 seconds.
- **A form waits for its own reply.** With two forms on a page, the reply to one opened the other, and could empty it. Now each form opens, and after a success is empty, only at the reply to its own submit. If a script of the page sends the message in place of the client, the form belongs to that message.
- **A form opens when its action gets lost.** If the connection closes before the reply, the form opens and keeps its text. `lvt:done` and `lvt:error` fire with the error `_general`, also when the connection does not come back.
- **An old answer over HTTP does not change the page.** Without a WebSocket, the answer to a first click can arrive after the answer to a second one. The page then showed the older state. The client now asks for the full page, and the validation errors of the old answer stay. The end of an upload is different: the server says which answer is older, and the client shows both in this order. So after a form with a file, the page shows the newest of the two results. An older server does not say it, and then the answer that arrives last wins, as before.
- **A form with many fields goes out quicker.** With 10,000 fields, the client needed 1 second to make the message. It now needs 23 ms.
- **An element that a script added gets its handlers at the next update.** Before, some of its `lvt-*` attributes stayed without a handler until an update that added an element too. An example is `lvt-el:` with an event such as `mouseenter`.
- **An update does not fail at an element with `lvt-ignore-attrs`.** When the server removed an attribute with a colon in its name from such an element, for example `lvt-on:click`, the update failed and the page stayed old.
- **A message of an unknown kind changes nothing.** The client took it for an update, and stopped in the middle of it.
- **An element stays when something comes or goes beside it.** A banner that appeared above a form could make the form new, and the user lost the typed text, the focus and the selection. The client now knows from the template which part of the page changed, so all other elements stay. This is also so when rows of a list change in the same update.
- **An element that was left alone gets its new content later.** The client does not change an element whose `lvt:before-update` a listener cancels. The content came only when the server changed it again. Now it comes with the next update after the reason ends.
- **An update that starts in the middle of another one waits.** A handler for `blur`, or a custom element, can start an update while the client changes the page. The page could then be wrong. The second update now runs after the first one and its `lvt:updated`.
- **An update after which the client stopped is not lost.** After an error while it changes the page, the client compares the full page at once. If this fails too, it keeps its last good state, and the next update compares the full page.
- **Text that the user typed stays until the server has it.** A push of a different person replaced the text as soon as the user left the field. Now it stays, also after the save is refused or lost, and after a new connection. The same applies to a tick, a choice in a radio group and a choice in a `<select>`. In a random test in Chrome, the client before lost text in each of the first five runs. The new one lost none in 330 runs.
- **An automatic save that your app does not store loses no text.** Your `Change()` can check a field and give no error, without storing it. The client then keeps the text of the user. The text is safe after a submit, or when the page brings exactly this text.
  - It also stays if your app keeps the text of `Change()` only in the state, and a push then loads the record again. But if the page had a different value since then, for example the text itself, a value of the server shows. So an undo, a button that counts down, or a new record shows its value.
  - A second button of a form, such as "Add tag", also sends the other fields. With a core of the same release, a field that its action did not read counts as not saved.
  - With a core of the same release, the client knows which fields `Change()` read. When a different person then changes the value, the field shows the new value as soon as the user is not in it. An example is a price that the app writes as `1.5` for `1.50`.
  - With an older core, the field shows such a change only after a submit or `ctx.ResetField`.
- **An automatic save goes out again after a lost connection.** If the connection fails before its answer, the client sends the field again after the next update, for example the first one of a new connection. It does this one time, and only if the page of the server does not have the text. It does not do it if a different person changed the field in the meantime, or if a later submit has the field. The field then still shows the text of the user, which is not sent.
- **A letter that the user deleted does not come back.** With a save during the typing, the answer to the save of `ab` came after the user deleted the `b`, and the field showed `ab` again when the user left it.
- **A field shows the answer to its save.** If the app stores `ANNA` for ` anna `, the field shows `ANNA` after a submit, also with the focus. After an automatic save, it shows it when the user leaves the field.
- **The caret stays with its words also before the user types.** If the server changes the field that the user is in, marked words stay marked. If all text was marked, all of the new text is.
  - A number or an email field gives a script no caret. While the user is in it, the client shows a new value of the server only as the answer to an action of the user. Otherwise it shows it when the user leaves the field. What the user types there also stays as typed: a push does not take the dot out of `1.`.
- **A `<details>` and a popover stay open.** A `<details>` that the user opened closed at the next update. Now it closes only after a choice in it, for example a button, a link or a radio button. It then closes with the next update that changes the page, also if this is a push. The form of the choice can also be around the menu, and a script can send it or give the focus back to the menu. The menu stays open after an automatic save, after an error, and after a button in the `<summary>`. It also stays open if the user did something else since the choice, or is in a text field or a select in it. A popover showed old content while it was open. And a dialog that the user closed stays closed, until the server changes it.
- **A checkbox with `lvt-on:click` goes back if the server refuses the click.** It stayed ticked. This is also so for a radio button.
- **The page changes while the user is in a field with a `<datalist>`.** Before, nothing on the page changed until the user left the field. The open list of suggestions stays open.
- **An open `<select>` and an open date picker stay open** when the rest of the page changes.
- **A part of a date does not go away.** A push that changed the value, `min` or `max` removed the part that the user had typed.
- **A word that the user composes is not broken by an update**, for example in Japanese or on the keyboard of a phone.
- **A button without a value sends no value.** After a component such as `<sl-button type="submit">` sent a form two times, the action got `"value": "undefined"`.
- **An update does not take the focus from another element.** After an update, the client gave the focus back to the field that had it before, also if the user or a script had moved it to a button or an editor. If the update removes or hides the element with the focus, such as a list of suggestions, the field from which the user came still gets it. If this field is gone too, the one that took its place gets it, for example the editor that opens in a different row. After the user sends a form, the text field or select in which he was last still gets the focus back. It gets it one time, with the next update that changes the page, also if this is a push. It does not matter if a script or a custom element sends the form, also from outside of it. If the user presses something else, a key such as Tab or an arrow, or a different field, the focus stays where the user put it. A letter goes to the page, for example to a shortcut. If the update brings the next step of the form, or locks the old field, the new field with `autofocus` gets the focus. A custom element that did not draw its field yet, such as `sl-input`, gets one more try when it drew. There is no try if the page scrolled or the user did something since. An iframe keeps the focus, and a new element does not take it from an element that a script focused. The button that sends the form does not count.
- **The focus comes back to a field or button that was locked or hidden for some time.** This applies to `lvt-form:disable-with`, a locked `<fieldset>`, and `disabled` or `hidden` of the server. It comes back only if the user went nowhere else. Before, only a text field in a form got it back.
- **A text field locks or hides only after the user left it.** If the server adds `disabled`, `readonly`, `hidden` or `inert` to the field that the user is in, this waits for the first update after the user left it. So the click on Save still sends the text.
- **A table that a script of the page sorted stays sorted while only values change.** Before, a change of a text beside the table brought the order of the server back. Now this order comes back only when the server adds, removes or moves a row. This does not apply to a list in a row of another list.
  - A refused drag still goes back, as the next entry says.
- **A drag that the server refuses goes back.** A script of the page moves a row and sends the action. If the answer is an error, the list that the row left and the list that it came to get the order of the server. This also counts for a refusal of `WithActionGuard` or of the rate limit, and over HTTP for a status of 4xx.
  - A row counts as dragged if the script moves an element that the user pressed, or that a key moves. A sort of other elements does not count.
  - The action takes these lists only if it goes out before the next click or key of the user. A drag without such an action stays, also when a later action is refused.
  - **Your app has to keep the new order when it accepts the action.** If it does not, a later refusal shows the old order in these lists.
  - If two such actions are open, the lists wait for the last answer.
  - **If your page moves the row back itself,** for example in a handler for `lvt:error`, remove that code.
  - A save during the typing takes no list with it.
- **An update leaves a dragged row where the user holds it.** While the pointer is down, an update writes texts and new and removed rows, but it does not move the row. Before, a change in the target list put the row back, and the drop sent the old list to your app.
  - Give the rows a `data-key`. Without it, an update can draw the row again in its old list while the user still holds it.
- **In a list without a key, what the user typed stays in its line.** If another person fills one of several blank lines, the text, the ticks and the focus of the user stay where they are. If the first automatic save of a new row gives it an id, the next save has this id, also if a new empty row comes at the same time. The list is also quicker: with 1,000 rows, a change of one takes 11 ms and not 29 ms in Chrome.
- **The field that the user is in keeps what a script or the user changed on it.** Examples are the height of a `<textarea>` that grows, a password that the user made readable, and `aria-expanded` of a list of suggestions. The client writes only the attributes that the server changed.
- **A checkbox or radio button with `lvt-on:click` keeps its tick if the template never writes `checked`.** After a refused action, it goes back.
- **The caret stays with its word** when the server changes the text of the field. The scroll position of a `<textarea>` stays too.
- **The server can change an attribute that `lvt-el:setAttr` or `lvt-el:toggleAttr` set.** The value of the client stayed for good.
- **A page with a `<script>` in it is read as the browser reads it.** After an update, a `<table>` after an open `<p>` was in that `<p>`, and a `<noscript>` with `&amp;` had the wrong text.
- **The page keeps its scroll position after a sort.** Before, the browser could follow one row to its new place, so the page jumped. This is also so for a box with a scrollbar. It is also so for a box with `flex-direction: column-reverse`, and if a script of the page reads the layout during the update.
- **A row that moves keeps its scroll position and the page in its `<iframe>`.** This needs a browser with `moveBefore`, such as Chrome 133.
- **Rows without an end tag stay correct.** If the rows of a list have no `</li>` or `</tr>`, an update could write the text after the list two times, or lose it. This is legal HTML, so it now works as other lists do.
- **A `<select>` keeps the option that the user chose when a list changes.** The choice could go to a different option when rows moved, or when the option went to a different place.
- **A `<select size="4">` without a choice stays without one.** An update inside it chose the first option.
- **A tick stays right when its row goes.** If the chosen radio button of a group went with its row, the others could all stay empty. Now the group shows what the server says. This is also so when a button goes to a row with a different form.
- **A new `<select>` does not show an option of a disabled `<optgroup>`.** Without a chosen option, the client can now choose only one that the user can choose, as the browser does.
- **A large list becomes empty quickly.** With 10,000 rows, this took 12 seconds in Chrome. It now takes 0.2 seconds.
- **An update of a large list is quicker.** The client no longer reads the rows that did not change. This applies to each list whose rows are one element, also without `data-key`, and to a change beside such a list.
- **A slow page does not lose its connection.** The client waited only for the answer to its ping. A large page or the progress of an upload can come before this answer. Then the client closed a good connection. Now each message of the WebSocket ends the wait. An answer over HTTP does not, because it says nothing about the WebSocket.
- **A list with infinite scroll does not repeat a failed `load_more` without a pause.** After an error, the client sent the action again at once if the end of the list was still in view. Now it waits for 1 second, and for twice as long after each more error, up to 30 seconds. If the user scrolls away and comes back, it sends the action at once.
- **The client goes to the page to which the server sends an upload.** Without a WebSocket, `WithActionGuard` can redirect the start of an upload, for example to the login page. The page got only `lvt:upload:error`.
- **If the server refuses all files of a choice at once, the page always gets `lvt:upload:error`.** The server can refuse them with one entry that has no file name. The client then took the files out of the input, but gave no reason.

### Added

- **`data-confirm="Delete this item?"` asks before a click or a submit.** It uses `window.confirm`, and works on a link, on an element that sends an action, on a submit button and on a form. It also works on a button with `command`, for example one that closes a dialog. After No, nothing goes to the server. The browser does not post the form, follow the link or run the command. It also works before the client is connected, and on a page with a strict Content-Security-Policy.
- **The page hears of an error in the template that is not in the reply to an action.** `lvt:error` then fires on the element with `data-lvt-id`, with the code `render`. `detail.message` is a text for the user. For the later result of an action, `detail.answers` is the number of this action. The page stays as it is. If an action still waits for this answer, it ends, and its form opens and keeps its text. `detail.errors` is an object in each `lvt:error` now, so one listener can read `Object.keys(event.detail.errors)` for this event and for the one of a form.

- **`ctx.ResetField` of core works.** The field with this `name` or `id` shows the value of the server again, also if this value did not change. A `<details>`, a dialog or a popover goes back to the state of the template. If no element has the name, the console has a warning.

### Changed

- **The browser loads the page of a link to a different path.** Before, the client fetched the page and put it into the open one.
  - The scripts of the new page now run. Before, they did not.
  - Back shows the old page with its scroll position. It also has the typed text, if the browser kept the page.
  - `window`, timers and players of the old page end with it, as on each other website. To keep them, use a link that changes only the query.
  - **Without a WebSocket, a link that changes only the query also loads the page.**
  - A link that changes only the query still updates the page over an open WebSocket. So do Back and Forward.
- **A click on a link to the address of the page runs `Mount` again.** Before, nothing happened. So "Try again" needs no extra parameter in its address. A link with `lvt-on:click` runs only its action there, and a link to `#` still does nothing.
- **An action over HTTP goes on if the user opens a link.** The browser stopped its request with the page. This applies to a request with less than 5,000 characters. For a longer one, the link waits for the answer for at most one second.
- **One act of the user sends one action.** The element nearest to the click or the key wins. Before, a click could send two actions. **If your page needs both, do the work of both in one method.** Examples:
  - A click on Delete in a row with `lvt-on:click` sends only `delete`. A click on a label sends its action one time.
  - A submit button with its own `lvt-on:click` sends this action, and the form does not go out. Enter in a field still sends the form, if one of these is true: the form or this button has a name for its action, or the form has another submit button without `lvt-on:click`. An `<input type="image">` is such a button too. If not, Enter runs the action of the button, as a click on it does.
  - A field with `lvt-on:input` or `lvt-on:change` does not also call `Change()`. **If your `Change()` reads such a field, call the same code from both methods.** If a script of your page stops the event of such a field, neither method runs, and the text is not saved.
  - A held Enter sends a form one time. Enter while the user composes a character sends nothing.
  - An app inside another app gets its own clicks, and the outer one does not.
- **`Change()` gets each named field that has no `lvt-on:input` or `lvt-on:change` of its own.** It never gets a password, a file or a private field, and nothing from a form with `lvt-form:no-intercept`. `lvt-mod:debounce` sets its pause.
  - It also gets nothing from an element with `lvt-ignore`, because this part belongs to your script. Before, it got a select there, and a field whose value the template wrote. Such a field still goes with its form, and a script can send its value with an `lvt-on:input` on the field.
- **A save that waits for a pause goes out before the click that comes after it.** So the text goes into its own record, also if the click opens another one. Before, it went last, or got lost. A link to another page waits for the answer to the save, for at most one second. So the next page shows the text. If the user clicks another link in this time, only the last link opens. If the user presses Back in this time, the browser can go one page further back than before.
- **`lvt-on:window:click` and `lvt-on:window:submit` also get a click or a submit that the client takes itself,** for example a link to a page of the app, or a button with an action. Before, `lvt-on:window:click` never ran, also for a click on a plain text. An event that a script of the page stops still gives nothing.
  - **Put the listener inside the `{{if}}` that shows the menu.** If it is always in the page, the click that opens the menu also closes it:

    ```html
    <button name="open">Menu</button>
    {{if .IsOpen}}<ul lvt-on:window:click="close"><li>...</li></ul>{{end}}
    ```
- **A page script that replaces `liveTemplateClient.send` and drops a message must not use `lvt-form:disable-with` for this message.** No answer comes, so the button stays locked, and a form with a `<fieldset>` stays locked too. This now also applies to a button outside a form.
- **`lvt-on:` works with each event name,** for example `dblclick`, `paste`, `focus` or an event of your own script. A name that was not in a list did nothing. `delegatedEvents` of `registerAttribute` has no effect any more.
- **A `<select multiple>` and several fields with one name arrive as a list.** A hidden field with the name of the select says what to send without a choice. If it has a value, the list has this value. If it is empty, the list is empty. A checkbox with `lvt-on:change` sends its value, and `false` without the tick. An element with `lvt-on:change` around a field sends the name and the value of the field.
- **A throttled field sends its last value too.** A slider with `lvt-mod:throttle` stopped at an old value.
- **The browser sends a form that is not for the app,** for example a search with `method="get"` and an `action`, or a form to a different server.
- **`embedded: true` replaces `updateDocumentTitle: false`.** The option is for an app inside a page that is not its own. Such an app now changes nothing outside its element, also not the address. It does nothing at Back and at the part of the address behind `#`. TypeScript shows an error for the old name, but JavaScript does not. A link of the app with a new query shows in the app, and the browser opens each other link.
- **An import of the npm package connects nothing.** `new LiveTemplateClient()` and `connect()` start it. Before, the import also connected the first app of the page. The file for the script tag, `dist/livetemplate-client.browser.js`, still does this, and so does `import "@livetemplate/client/browser"`. The package also exports `attachEvents`, for a page with a connection of its own.
- **`lvt-fx:highlight` flashes only if the update changed something in the element, or if the element is new.** Before, each update flashed all of them, and so did the start of the page.
- **An update that changes only texts is quicker.** The client writes the text where it was the last time, if nothing else on the page changed. A page can have the same number in more places. On a small page, it takes 0.09 ms and not 0.18 ms in Chrome. The first change after a script moved a row in 1,000 rows takes 5 ms and not 7 ms.
- **A text that the server did not accept stays in its field, also if the server then changes the value.** If your action refuses a text and wants it gone, call `ctx.ResetField("name")`. Before, a changed value replaced the text.
- **A dialog that the user closed does not open again by itself.** If the server still renders `open`, call `ctx.ResetField` with the `id` of the dialog in the action that opens it.
- **`data-confirm` is not data any more.** Its text came to the server as `confirm`. If your action reads `confirm`, use a different name, such as `data-confirmed`. If a script of your page already asks with `data-confirm`, remove it, because the user then gets two questions.
- **The value of a form field goes to the server as text, as the user typed it.** `10` came as a number and `true` as a bool, so core had to guess the text again. Spaces at the ends stay too. A checkbox is still a bool, and several with the same name are a list. The value of a button and of a `data-*` attribute is text too, so `data-zip="01234"` keeps its zero. `GetInt` and `Bind` of core give the types. An app must use the core version that names this client: an older core reads 0 from ` 10 ` with `GetInt`.
- **Each action over the WebSocket has a number, `n`.** Core repeats it as `answers` in the reply, and in the later results of the action. So the client knows which of its actions still wait for their answer.
- **The object that you give to `updateDOM` belongs to the client.** The client keeps parts of it, so do not change it after the call. Make a new object for each update.
- **`updateDOM` says if the update failed.** Its result has `ok`, and after an error also `failed` with the `stage` and the reason. It throws no error. An app that gives it the messages of its own connection must then send it the full tree.
- **A page can still replace `updateDOM`.** The messages of the server go through your function. It can be `async`, wait before it calls the function of the client, give it a copy of the tree, or give back nothing.
- **`lvt:updated` also comes after an HTTP answer, and says why.** Before, it came only after a message of the WebSocket. Now it also comes after an action, an upload or a failed request over HTTP. `detail.rules` names the rules that the client used to change the page. `action` and `success` are absent when the update answers no action of this page.
- **The client warns when the server writes another message format.** Messages have a format number, which is 4 now. With another version of core, the console has one warning. The server writes one warning too.
- **A row key has one form in messages: the text as the HTML source has it.** A key `a&b` comes as `a&amp;b`, in the rows and in the operations. The client compares keys in its tree as text, and decodes a key only when it looks for the row on the page, as the browser decodes an attribute. Before, a list with keys such as `data-key="row-{{.ID}}"` lost each row whose key holds `&`, `"`, `'`, `<` or `>` when the list was sorted. This client needs the core version that names it. With an older core, a list with such keys can lose rows.
- **An update does not connect an attribute that a script set on an element of the page.** Before, the next update that added an element also connected it. This is about `lvt-el:` with an event of the browser, such as `mouseenter`, and about an attribute that you registered with `attribute`. Put the attribute in the template, or add the listener in your script.
- **The client compares the page with its own code, and no longer with morphdom.** So the npm package has no dependencies. An element with a `data-key`, or a row whose list has an `id` as its key, stays the same one if the key is the same. Any other element stays if it comes from the same place in the template. A new row with a `data-key` is always a new element. Before, it could get the element and the typed text of a row that went.
- **An open popover changes at once.** Before, the client left all of it as it was until the popover closed, apart from the rows of a list. It stays open while its content changes. To keep the content of an open popover as it is, put `lvt-guard` on it and cancel `lvt:before-update`.
- **The list of the server wins over rows that a script of the page added.** Such a row now goes with the next update that changes the page. To keep it, put `lvt-ignore` on the element around the list, or `lvt-guard` with a listener that cancels `lvt:before-update`. If a script moved the rows of the server, for example in a drag, the next update puts them in the sequence of the server. This also applies to a card that a script moved to a different list.
- **A listener of `lvt:before-update` must not change the page.** The client plans the update before it changes the page, and the event comes in this plan. If a listener removes or empties a row, the text that the user typed there can go away. If it writes a text, this text can stay. Before, the update repaired both. Cancel the event, or write in `event.detail.to`, which is the new element. To change the page after an update, listen for `lvt:updated`.
- **An update takes back what a script changed on the page, as before.** For example, the text "Adding..." of a button goes, and a script that formats prices after each update always gets the text of the server.
  - As before, a row with a `data-key` keeps the change while an update only changes other rows of its list. A row that is known by its `id` does not keep it.
  - **As before, a row can stay as the script left it.** Its list must be directly in the template of the page, its rows must have a key and no list inside, and the update must change only rows of lists. So a translated row stays when a new row comes.
- **A custom element can keep what it drew in more cases.** An element that draws itself from its attributes, in `attributeChangedCallback`, works as before: an update runs it again on the new HTML. It now also draws itself in a row with `data-key` whose value changes, where it stayed empty. An element that draws itself only in `connectedCallback`, or later, still needs `lvt-ignore`, as before. An element that counts its rows, or puts another one beside itself, such as a tooltip, also keeps what it drew. If the code of an element needs its parent and has an error without it, the error can occur one time more for its class, and not for each element. With 1,000 such elements with lists, an update of all of them takes up to a third longer than before this release. With 4,000 it takes less. With 3,000 nested ones it takes about twice as long.
- **The handlers of an update run in a different sequence.** `onElementAdded` runs first for the elements that got a new attribute, and then for the new elements. `onElement` runs after that, for the elements in the sequence in which they came. Before, both followed the places of the elements in the page.

### Removed

No app that we know uses one of these.

- **`lvt-debounce` and `lvt-form:action`.** Use `lvt-mod:debounce`, and the `name` of the button or of the form.
- **`data-lvt-force-update`.** The server's value wins by the usual rules, for example when it renders another `checked` than last time. `ctx.ResetField` shows it at once.
- **`lvt-mounted`, `lvt-updated` and `lvt-destroyed`.** Register an attribute with `registerAttribute` instead. The client no longer runs JavaScript from an attribute of the page.
- **`lvt-fx:{effect}:on:{trigger}`.** The effects run after every update. For a DOM event or a state of an action, use a class with `lvt-el:addClass:on:{trigger}`.
- **`lvt-scroll-away` and `lvt-form:emit-submitter`.**
- **`lvt-no-intercept`.** Use `lvt-form:no-intercept` or `lvt-nav:no-intercept`.
- **A `<template shadowrootmode>` in an update** no longer becomes a shadow root. One in the first page still does, because the browser makes it.
- **Six names of the npm package:** `loadAndApplyUpdate`, `compareHTML`, and the methods `applyUpdate`, `applyUpdateToHTML`, `reset` and `getStaticStructure` of the client. Use `updateDOM` and `getTreeState`.
- **Data that no server sends:** an `else` or an `sm` in a list, and values that are arrays. List operations for a slot without a list are now an error. Before, the client kept them as the text of the slot.

## [v0.39.8] - 2026-12-21

### Added

- **An embedded app can leave the title of the host page alone.** A page that embeds a LiveTemplate app that it does not own, such as a widget in a docs page, creates the client with `updateDocumentTitle: false`. The client then never changes `document.title`, neither for a live `<title>` in an update nor after a link navigation. The default keeps the title updates as before. Fixes #196.

## [v0.39.7] - 2026-12-21

### Fixed

- **A field marked `data-lvt-redact` keeps its value in the browser in every message the client sends.** The client now sends the placeholder instead of the value in all of these:
  - an `lvt-on:input` on a field with no `name`;
  - a field tied to its form with `form=`;
  - a field sent with an upload by `lvt-upload-with`;
  - a message sent before the socket opens;
  - `client.send`.

  The `lvt:pending` event gets the placeholder too, also the one that a form submit fires.
- **An empty `data-lvt-redact` now redacts.** Because the attribute names no field, the client uses the field's `name` as the field. A field with no `name` uses `value`, but only in its own action, so other actions still send their `value`.

### Changed

- **Redaction matches a field by its name across the page.** When a message holds a key that is the `name` or the `data-lvt-redact` field of a marked field, the client sends the placeholder. A field with the same `name` in another form is then also sent as the placeholder.
- **A marked field with no `name` is sent under its `data-lvt-redact` field.** Before, its key was `value`.
- **The action data no longer holds an `lvt-redact` key.** The client no longer copies the `data-lvt-redact` attribute into the data of an action.
- **The automatic `change` action skips a marked field.** Typing in a field marked `data-lvt-redact` no longer sends `change`.
- **The automatic `change` action also skips a field that shares a key with a marked field.** That is a field whose `name` is the `name` or the `data-lvt-redact` field of a marked field on the page. Because the client would send the placeholder for that key, the field no longer sends `change`.

## [v0.39.6] - 2026-12-20

### Fixed

- **A checkbox or radio shows the server's change.** When the server changed whether a box was ticked, for example because another tab saved, the open page kept the old state. The next submit could then send the old state back. A box that the user has changed still keeps the user's choice.

## [v0.39.5] - 2026-12-20

### Fixed

- **Rows keep the whitespace between them.** When a live update added, moved or removed a row, the line break or space between two rows could go missing, and inline rows ran together.
- **Focus stays where it was.** When an update compares the whole page, the focused button or field keeps its focus. It no longer jumps to another field with the same name.
- **A key can be on the page twice.** Rows went stale, or disappeared, when two lists had the same keys. They are now told apart by their place.
- **Keys with an escaped character work.** A row with a key such as `a&b` was lost in a reorder.
- **A forced update in a list row is not held back.** A row with `data-lvt-force-update` used to wait while a field with a datalist had focus.

### Changed

- **Two lists with the same keys update faster.** An update of one of them compared the whole page. It now changes only that list's rows: with 1,000 rows in each, it takes about 5 ms instead of 16 ms.

## [v0.39.4] - 2026-12-19

### Changes

- fix: a keyed list is updated in place whatever is beside it (#193) (d6078ca)



## [v0.39.3] - 2026-12-19

### Changes

- fix: a link whose server answer is a redirect shows the final address (#192) (b0ed9ac)



## [v0.37.0] - 2026-12-18

### Changes

- fix: a successful submit unticks the checkboxes the user ticked (#191) (9d9ff25)



## [v0.36.2] - 2026-12-18

### Changes

- fix: a successful submit clears a field the render moved into a new form (#189) (4d6e2a9)



## [v0.36.1] - 2026-12-18

### Changes

- fix: typed values survive an element inserted mid-form (#188) (262fe68)



## [v0.33.1] - 2026-12-15

### Changes

- feat: set the page title from an update's "title" field (#187) (42a6e97)



## [v0.33.0] - 2026-12-13

### Changes

- fix: keep a keyed range's rows when the same update adds content before it (#186) (95de74b)



## [v0.30.0] - 2026-12-08

### Changes

- feat: warn in debug mode when two elements share a key (c4f8fc6)
- fix: an unknown lvt-fx:animate mode no longer blocks a later correction (#184) (d0a1f98)



## [v0.29.3] - 2026-12-07

### Changes

- fix: a form with a control named reset no longer stays locked (#183) (41a2d36)



## [v0.29.2] - 2026-12-06

### Changes

- fix: keep the submit lock on when a render lands mid-request (#182) (23ebf5c)



## [v0.29.1] - 2026-12-04

### Changes

- lvt-guard, and a range insert that adopts an existing row (#180) (c45ccf9)



## [v0.27.1] - 2026-12-03

### Changes

- fix: scoped trigger matching, remove lvt-persist, server-set upload chunk size (#179) (c9ea83c)



## [v0.27.0] - 2026-11-24

### Fixed

- **A value that starts with `{{` and ends with `}}` renders as sent.** The
  renderer showed such a value as empty, so text like `{{host}}/users/{{id}}`
  from an `.http` file, or a body of `{{payload}}`, disappeared from the page.
  The server never sends a template action as a value, so every value is data.

## [v0.26.0] - 2026-11-23

### Added

- **The client reads a message's statics table.** livetemplate releases after
  v0.26.1 send each statics array that repeats within one message once, in a
  top-level `"S"`, with `"s": <index>` where it repeats (tree-update spec §2.5).
  `expandStaticsTable` resolves the indexes as a message arrives, before
  anything reads or merges it, so the rest of the client sees arrays as before.
  A message without `"S"` is unchanged, so this client also works with older
  servers.

## [v0.25.12] - 2026-11-22

### Removed

- **prereview's ten attribute handlers left the client.** They now ship in
  prereview's own bundle, which registers them through the public API
  (livetemplate#473 Phase 4). prereview was their only user:
  - `lvt-fx:area-select`, `lvt-fx:region-select`, `lvt-fx:text-select`,
    `lvt-fx:viewport-report`, `lvt-fx:proxy-bridge`, `lvt-fx:preview-bridge`,
    `lvt-fx:url-hash`, `lvt-fx:resize`, `lvt-fx:auto-click` and
    `lvt-spy`/`lvt-spy-link`.

  The minified bundle is 31 KB smaller (153,375 to 122,218 bytes). A page that
  still uses one of these attributes without loading a bundle that registers
  it gets the existing "no attribute handler claims it" warning after `load`.
- **`lvt-fx:iframe-autoheight` is gone.** Nothing used it;
  `lvt-fx:preview-bridge` had replaced it.

### Changed

- **A low-level handler that omits `claims` now claims its own `name`.** The
  built-ins already got this default, but a handler registered from outside the
  client claimed nothing, so a page using its attribute warned that nothing
  handled it. `claims: []` still claims nothing.

## [v0.25.11] - 2026-11-22

### Fixed

- **`lvt-fx:scroll="bottom-sticky"` keeps following when one render adds
  many rows.** Whether to follow was decided from the position after the
  render. A list that started empty and then got 200 rows at once was left
  far from its new bottom, as if the reader had scrolled up, and stopped
  following. Following is now decided by the reader's scrolling: scrolling
  up away from the bottom stops it, and scrolling back near the bottom
  resumes it. A scroll moving down, such as a smooth scroll in progress,
  never stops it.

## [v0.25.10] - 2026-11-21

### Fixed

- **A checkbox or radio wired with `lvt-on:change` now shows a change the
  server makes by itself.** The client keeps a checkbox or radio the user set.
  So a change the server made on its own never reached it: a keyboard
  shortcut, say, or another control bound to the same state. Such a control
  now takes the server's `checked` when the server renders a different value
  than it did last time. That includes a handler on an ancestor such as the
  form. A handler that only logs never changes what it renders, so the user's
  selection still wins there, as documented.
- **Focus restore survives an id, field name or key holding a quote, colon or
  bracket.** The focus manager built `#id`, `[name="..."]` and
  `[data-key="..."]` selectors from raw values, so such a value broke the
  lookup. Every selector the client builds is now escaped (#170).

## [v0.25.9] - 2026-11-18

### Fixed

- **An `lvt-on:*` click before the WebSocket opens is no longer lost.** The
  `lvt-on:*` and `lvt-on:window:*` delegators were set up only after the
  handshake, so on a slow connection a click on an `lvt-on:click` button, or on
  a named button outside a form, did nothing. They are now set up before the handshake,
  and what they send is queued until `connect()` has chosen WebSocket or HTTP,
  like a custom attribute's send since v0.25.8. A form submit is the
  exception: until the first transport is chosen, the client leaves it to the
  browser, so it still reaches the server as a native POST if the connection
  never opens. With the loading indicator on (the default), form controls stay
  disabled until the first render, as before.

## [v0.25.8] - 2026-11-17

### Fixed

- **A click on a custom attribute before the WebSocket opens is no longer
  lost.** `connect()` armed registered handlers only after the handshake, so on
  a slow connection the server-rendered page was clickable with nothing
  listening. Handlers now arm on the SSR'd markup before the handshake. What
  they send while the transport is still being chosen is queued, then sent once
  `connect()` has picked WebSocket or HTTP. The queue avoids the HTTP fallback
  for a socket still connecting, whose POST would race the WebSocket mount.

## [v0.25.7] - 2026-11-16

### Fixed

- **`lvt-fx:text-select`: tapping the Comment button on iOS sends the selection.**
  iOS dismisses a non-editable selection when you tap outside it, and web
  events can't stop that. The button used to read `getSelection()` when its
  click ran, found it empty, and sent nothing. It now sends the range it was
  shown for. A collapse while you're still pressing the button no longer hides
  it. A touch or pen release inside the button commits, so the tap works even
  if the platform drops the click; sliding off still cancels. Keyboard Enter
  still reads the live selection.
- **`lvt-fx:text-select`: on a coarse pointer the Comment button is pinned to
  the bottom centre of the viewport.** iOS draws its Copy / Look Up callout
  above or below the selection depending on where it sits on screen, so a
  button placed beside the selection could end up under it. The offset is
  `env(safe-area-inset-bottom)` plus `--lvt-text-select-bottom` (default
  `16px`). A mouse keeps the button just above the selection.

## [v0.25.6] - 2026-11-15

### Added

- **`ctx.signal` on a declarative handler's `ElementContext`.** An `AbortSignal`
  that aborts when the element stops being armed: its attribute is removed or
  emptied by a server diff, it detaches, or its client tears down. It aborts
  just before `onElementRemoved` runs. Pass it to what `onElementAdded` wires up
  (`addEventListener(type, fn, { signal: ctx.signal })`). Without it, a listener
  added in `onElementAdded` outlived the attribute, so the element kept reacting
  after the server disarmed it, and a re-armed element got a second listener.
  The README's copy-button example had this bug and now passes the signal.

  `signal` is a required member of `ElementContext`, so a TypeScript test stub
  typed as a full `ElementContext` stops compiling until it adds one. Type the
  stub as `Partial<ElementContext>` and cast it, as the README's Stability
  section now says.

## [v0.25.5] - 2026-11-15

### Changes

- feat(region-select): fall back to the smallest wrapper when a box hits no content (#165) (6ca55d1)



## [v0.25.4] - 2026-11-15

### Changes

- fix(tree): replace a node that switches between a range and a non-range (#164) (90e4418)



## [v0.25.3] - 2026-11-14

### Added

- **Register an attribute from an inline script: `window.lvtAttributes`.** An
  inline `<script>` ignores `defer`, so one placed after the documented
  `<script src=… defer>` client tag ran *before* the client and found no
  `LiveTemplateClient` global. Push handlers onto
  `(window.lvtAttributes ||= []).push(handler)` instead. Anything queued is
  registered when the client loads, and later pushes register immediately.
- **A warning for `lvt-*` attributes nothing handles (livetemplate#473).** The
  server now sends every attribute name a template uses. After the window `load`
  event, the client warns once for each name no handler claims. An attribute
  without a handler does nothing, silently. Expect this to surface dead
  attributes in existing templates (`lvt-click`, `lvt-change`, `lvt-data-*` are
  not attributes this client implements). Low-level handlers declare their names
  in a new optional `claims` field.
- **`delegatedEvents` on a handler** adds event types to the core event
  delegator. `lvt-on:my-widget-change="Save"` on a custom element now reaches
  the server once a handler declares `delegatedEvents: ["my-widget-change"]`.
  It works for handlers registered after connect too.
- **Handlers run over the server-rendered page at connect.** A page load only
  hydrates, so the first render changes nothing. Until now, a handler registered
  before connect did nothing until some later render added a node. Declarative
  handlers now always run at connect. Low-level handlers opt in with
  `runOnConnect: true`. The built-in `lvt-fx:url-hash` and `lvt-upload` handlers
  moved onto this path, replacing the two calls that were hardcoded into
  `connect()`.
- The handler interface's semver commitment is written down in the README.

## [v0.25.2] - 2026-11-04

### Fixed

- **A failed reconnect no longer freezes the page until a reload (#160).** When
  a live socket dropped and the reconnect ran while the network was still down
  (a phone waking from sleep, a Wi-Fi blip), the client fell back to HTTP mode
  and never tried the WebSocket again — the heartbeat and visibility paths both
  skip HTTP mode — so server pushes stopped until the user reloaded. The client
  now keeps retrying: on the next heartbeat tick (then backing off, capped at
  5 minutes), on a return to visible, on `pageshow`, and on the browser's
  `online` event. Actions still go over HTTP in the meantime. A server that
  reports no WebSocket at all, or a socket that fails on the very first connect,
  still falls back to HTTP for good, as before. An app that opted out of the
  heartbeat (`data-lvt-heartbeat-ms="0"`) gets no timed retries — it recovers
  on `online`, a return to visible, or `pageshow` only.

## [v0.25.1] - 2026-09-06

### Added

- **`lvt-*` attributes are now extensible: `LiveTemplateClient.registerAttribute()`.**
  Adding an attribute used to mean forking this library — writing a `dom/*.ts`
  module, importing it into `livetemplate-client.ts`, and inserting a call at the
  right position in a hardcoded ~20-entry sequence. An app that wanted
  `lvt-x:copy-to-clipboard` had no supported way to get one.

  There are two layers. Most authors only need the declarative one: declare an
  attribute *name* and get called per element.

  ```html
  <button lvt-x:copy="{{.ShareURL}}">Copy link</button>
  <script src="{{ lvtClientScriptURL }}" defer></script>
  <script>
    LiveTemplateClient.registerAttribute({
      attribute: "lvt-x:copy",
      onElementAdded(el, ctx) {
        el.addEventListener("click", () => navigator.clipboard.writeText(ctx.value));
      },
    });
  </script>
  ```

  The framework owns selector escaping, the DOM scan, per-element match
  tracking, empty-value rejection, and sweeping elements that lost the attribute
  or left the DOM — the sweep runs on every render, so `onElementRemoved` is
  never deferred — so the three classic mistakes (no sweep, listeners stacking
  on every render, a captured transport that dies at reconnect) are not
  reachable from this layer. `ctx.value` and `ctx.send` are live accessors, so a
  listener wired once still reads the current attribute value and dispatches
  through the current transport.

  Set `needsServerChannel: true` to get `ctx.send`; the message routes through
  the same path an `lvt-on:click` action uses, and the server cannot tell the
  difference. No server-side registration, no new wire message type, no build
  step.

  A `selectors` + `setup()`/`teardown()` escape hatch covers handlers with
  cross-element state; every built-in uses it, so an author is never on a lesser
  API than the framework itself.

  Registration is static and late registration is supported: calling
  `registerAttribute` after the client has connected runs the handler against
  the live DOM immediately, rather than waiting for the next render. That is the
  only sequence available to a second `<script>`, because `autoInit()` has
  already connected by the time one evaluates.

  Exported types: `AttributeHandler`, `DeclarativeHandler`, `LowLevelHandler`,
  `ElementContext`, `SetupContext`, `SendFn`, `HandlerCategory`.

  `registerAttribute` is deliberately unauthenticated, and grants no capability
  a page script did not already have: `window.liveTemplateClient.send()` has
  always been public, so any script with page access could already dispatch
  arbitrary actions. Server-side authorization is unchanged and remains the
  boundary that matters.

  Two limits worth knowing before you build on this. Registration is
  append-only — there is no `unregisterAttribute` yet, so a dev server that
  hot-reloads a handler bundle accumulates one live handler per reload; the
  production `<script defer>` pattern, where a bundle evaluates once, is
  unaffected. And `dispose()` runs when the *last* client on the page
  disconnects, because the registry is shared by all of them; per-client
  cleanup belongs in `teardown(root)`, which runs for each client as it goes.

### Changed

- **Every built-in attribute handler now runs through that same registry.** The
  hardcoded post-render call sequence and the matching `disconnect()` teardown
  list are gone, replaced by a loop over registered handlers. No attribute
  changed its spelling, semantics, or server-side treatment, and no template
  needs an edit; all 824 pre-existing tests pass unmodified.

## [v0.25.0] - 2026-08-15

### Changes

- docs(changelog): merge three orphaned [Unreleased] sections into their releases (#158) (9ac9b56)
- docs(readme): say what the client does, not what it enables (#157) (2c3978b)
- docs: pin the README CDN snippets, and make the release own them (#156) (ccae125)
- fix(release): promote the curated [Unreleased] instead of regenerating (#154) (a1d43e5)
- docs(changelog): curate the v0.20.0 entry after release.sh (6281b3f)



## [v0.20.0] - 2026-07-20

### Fixed

- **A field marked `lvt-upload-with` that cannot reach the handler now says so.**
  Fields only ever travel on the multipart upload path. Proxied always uses it,
  so `OnUpload` always receives them — but Volume goes over the WebSocket in
  chunks while the socket is up (falling back to multipart when it is down), and
  Direct PUTs straight to storage and completes with a metadata-only message.
  Neither carries form fields, so the server builds the
  `upload_<name>_complete` action's context from an empty map and the handler
  sees nothing, with nothing in the markup to explain it. The client now warns
  on both transports, naming the fields and the remedy — which differs: Volume
  delivers them on its multipart fallback, Direct never delivers them at all.
  (#152, livetemplate#508)

### Internal

- `scripts/release.sh` runs tests and the build before touching VERSION,
  package.json or CHANGELOG.md, and restores those files when a run aborts
  before committing. Previously a failing test left them rewritten, and since
  the script refuses to start on a dirty tree, the next attempt failed for a
  reason unrelated to the first. (#151)

  This release jumps 0.19.1 → 0.20.0 to track the core library's v0.20.0, which
  `scripts/release.sh` enforces on major.minor.



## [v0.19.1] - 2026-07-19

### Changed

- **BREAKING** feat(upload): form fields travel with a Proxied upload only when
  marked `lvt-upload-with`, replacing the previous serialize-everything-except-
  `type="password"` denylist (#150, livetemplate#452). A Proxied upload auto-fires
  on file selection, so the old default silently POSTed every co-located field —
  CSRF tokens, hidden secrets — to the upload endpoint with no submit-time moment
  for the user to notice. **Migration:** add `lvt-upload-with` to each field an
  `OnUpload` handler reads (typically a record id); an unmarked field now
  surfaces as a missing value in the handler rather than as a silent leak.

  This release jumps 0.18.2 → 0.19.1 to re-sync the client's major.minor with the
  core library (livetemplate v0.19.1), which `scripts/release.sh` enforces.

## [v0.18.2] - 2026-07-15

### Changes

- fix(event-delegation): bare-key shortcuts no longer fire under Ctrl/Meta/Alt (117b4fc)



## [v0.18.1] - 2026-07-14

### Changes

- fix(lvt-el): preserve client-applied class/attr state across morphs (#147) (#148) (015aa94)



## [v0.16.5] - 2026-07-09

### Changes

- ci: pin publish npm back to 11 (npm 12 --provenance is broken) (bc68eab)



## [v0.16.4] - 2026-07-09

### Changes

- chore(ci): bump CI to Node 22, return publish to npm@latest (#146) (c9141ad)
- ci: pin npm to the 11 line in publish workflow (Node 20 compat) (#145) (f1a0c1d)



## [v0.16.3] - 2026-07-09

### Changes

- feat(dom): text-select on rendered surfaces via data-surface="block" (3412905)



## [v0.16.2] - 2026-07-08

### Changes

- feat: lvt-fx:viewport-report directive for read-progress reporting (#144) (6377a0e)



## [v0.16.1] - 2026-07-05

### Changes

- fix: preserve one-shot scroll/autofocus guards across morphdom (#143) (8d5d3ec)



## [v0.16.0] - 2026-07-05

### Changes

- feat(client): liveness heartbeat — detect dead/zombie sockets and reconnect (#142) (60d1e3c)



## [v0.15.0] - 2026-07-01

### Changes

- feat(dom): lvt-fx:text-select — character-range selection over diff text (#140) (392c829)
- feat(dom): lvt-fx:preview-bridge for opaque-origin iframe previews (#139) (f6bf9a9)



## [v0.14.6] - 2026-06-28

### Changes

- feat(events): lvt-key modifier matching (Mod/Meta/Ctrl/Shift/Alt + key) (#138) (c2c837b)



## [v0.14.5] - 2026-06-28

### Changes

- Add opt-in lvt-mod:skip-when-typing guard for window keyboard bindings (#137) (2276693)



## [v0.14.4] - 2026-06-26

### Changes

- Durable <details> open + generic lvt-fx:resize directive (#136) (8b40091)



## [v0.14.3] - 2026-06-20

### Changes

- fix(morphdom): make lvt-on:click checkboxes/radios server-authoritative (#135) (28609e1)



## [v0.14.2] - 2026-06-17

### Changes

- feat: proxy-bridge directive + touch drag recovery (prereview --external) (#134) (bc55c01)



## [v0.14.1] - 2026-06-15

### Changes

- feat(directives): lvt-fx:region-select + shared box-drag spine (#133) (1f705d0)



## [v0.14.0] - 2026-06-13

### Changes

- feat(upload): WS-disabled fallbacks for Direct completion and Volume (#448, #449) (#132) (2bc5214)



## [v0.13.1] - 2026-06-12

### Changes

- fix(upload): bind SSR'd lvt-upload change handler on connect (#453) (#131) (6eb53ff)



## [v0.13.0] - 2026-06-11

### Changes

- feat(upload): serialize the form's fields into a Proxied upload (#130) (a4911c3)



## [v0.12.0] - 2026-06-11

### Changes

- feat(upload): client mode dispatch + Proxied/Preview/WS-disabled transport (#129) (947e52f)



## [v0.11.9] - 2026-06-06

### Changes

- Fix loading lifecycle stuck when an action produces no render diff (#128) (b1725cc)



## [v0.11.8] - 2026-06-01

### Changes

- chore(changelog): drop Unreleased block ahead of release (210bddb)
- feat: data-lvt-redact — Preview-mode field redaction (#127) (6e3f7c9)



## [v0.11.7] - 2026-05-30

### Changes

- feat: lvt-fx:url-hash — bidirectional location.hash ↔ state sync (#126) (77c23d7)



## [v0.11.6] - 2026-05-30

### Changes

- feat: lvt-fx:area-select — drag-rectangle pointer directive with final-coords dispatch (#125) (b590edc)



## [v0.11.5] - 2026-05-29

### Changes

- feat: hydrate Declarative Shadow DOM after morphdom inserts templates (#124) (8121860)



## [v0.11.4] - 2026-05-28

### Changes

- chore(changelog): strip v0.11.4 stub so release.sh regenerates it (55508c5)
- feat: per-action loading bar + lvt-fx:scroll=reset-on + lvt-fx:auto-click (#123) (08b37bb)



## [v0.11.3] - 2026-05-25

### Changes

- feat: lvt-spy directive for scroll-spy in-page navigation (#122) (dfc2cff)



## [v0.9.3] - 2026-05-25

### Changes

- feat: lvt-spy scroll-spy directive for in-page navigation highlighting

  New client-side directive that highlights `[lvt-spy-link]` anchor elements
  as the reader scrolls past corresponding `[lvt-spy]` targets in the page.
  Two modes: container (`lvt-spy="h1, h2, h3"` watches matching descendants)
  and element (empty attribute — the element itself is the target). Active
  link receives the `lvt-active` class. Trigger line is configurable via
  `--lvt-spy-margin` (default 25vh). Pure client-side, no server round-trips
  per scroll tick. Mirrors the lifecycle shape of `lvt-scroll-away`.



## [v0.9.2] - 2026-05-20

### Changes

- feat: lvt:error CustomEvent for topic_forbidden envelope (livetemplate#415, V14) (#121) (6d1d5b8)



## [v0.9.0] - 2026-05-13

This release aligns the client to the core library's v0.9.0 minor cut
(see https://github.com/livetemplate/livetemplate/releases/tag/v0.9.0).

### Changes

- feat: emit explicit submitter on the wire (livetemplate#237 Phase 2) (1385a5e)

  Client-side implementation of the explicit-submitter contract documented
  in livetemplate/livetemplate's `docs/proposals/explicit-submitter.md`.
  Phase 1 (server-side acceptance) shipped in livetemplate/livetemplate v0.9.0;
  this client release adds the client-side emission so the server can route
  the clicked-button action without falling back to the empty-value heuristic.

  - WS action message envelope now includes `submitter: <name>` when
    `SubmitEvent.submitter.name` is non-empty.
  - HTTP Tier 1 multipart submissions include an `lvt-submitter` form key
    alongside `lvt-action`.
  - New `lvt-form:emit-submitter` directive (opt-in, paired with
    `lvt-form:no-intercept`) injects a hidden `<input type="hidden"
    name="lvt-submitter">` into natively-submitted forms before the browser
    serializes. Wrapper-delegated so DOM swaps preserve it. Logs a one-shot
    `warn` per form when used on a GET form (URL-pollution caveat).

  `lvt-submitter` is now a reserved form field name (same shape as the
  existing `lvt-action` reservation). Apps that previously used a field
  named `lvt-submitter` for user data will see that value routed as the
  action; rename the field to avoid the collision.



## [v0.8.42] - 2026-05-06

### Changes

- fix: stylesheet check must run for non-LiveTemplate destinations too (369a060)



## [v0.8.41] - 2026-05-06

### Changes

- fix: full reload when SPA navigation crosses an app boundary (#119) (067827a)
- refactor: remove dead StaticsMap code (#17) (226811f)
- docs(README): cross-link to https://livetemplate.fly.dev docs site (#117) (c168b97)
- chore: Phase 1A migration ergonomics — shim, tests, docs (#46, #47, #48) (#116) (df2c1fd)
- ci: dispatch livetemplate/docs sync on release tag (#115) (dc0147f)



## Migration: Phase 1A breaking changes (v0.8.13 / v0.8.14)

If you're upgrading from `< 0.8.13`, the attribute surface changed substantially. Run
`grep -rn 'lvt-' <your-template-dir>` (or `grep -rn 'lvt-' .` from your app root) to
find call-sites that need updating.

### Renamed attributes

| Old | New | Phase |
|-----|-----|-------|
| `lvt-click`, `lvt-input`, `lvt-change`, `lvt-keydown`, `lvt-submit`, ... (16 event-specific attributes) | `lvt-on:{event}` (generic event router) | v0.8.13 |
| `lvt-{action}-on:{event}` (reactive shortcuts) | `lvt-el:{method}:on:{state}` | v0.8.13 |
| `lvt-data-*`, `lvt-value-*` | standard `data-*` attributes | v0.8.13 |
| `lvt-disable-with` | `lvt-form:disable-with` | v0.8.13 |
| `lvt-no-intercept` (on `<a>` links) | `lvt-nav:no-intercept` | v0.8.14 |
| `lvt-no-intercept` (on `<form>`) | `lvt-form:no-intercept` | v0.8.14 |
| (form action routing — implicit) | `lvt-form:action="..."` (explicit, highest priority) | v0.8.14 |

### Removed (no replacement — use the standard-HTML alternative)

| Removed | Use instead |
|---------|-------------|
| `ModalManager` / `lvt-modal-open` / `lvt-modal-close` | Native `<dialog>` element + `dialog.showModal()` / `dialog.close()` |
| `lvt-confirm="message"` | `onclick="return confirm('message')"` (standard browser API) |
| `lvt-disable-on:{event}` / `lvt-enable-on:{event}` reactive actions | `lvt-el:{method}:on:{state}` (e.g. `lvt-el:setAttr:disabled:on:save:pending`) |

### New Tier 2 namespaces

- `lvt-on:{event}` — DOM event handlers (Tier 1: standard HTML `onclick=...` is preferred when no server round-trip is needed)
- `lvt-el:{method}:on:{state}` — reactive DOM mutations driven by client state
- `lvt-fx:{directive}` — visual effects (`lvt-fx:scroll`, `lvt-fx:highlight`, `lvt-fx:animate`)
- `lvt-form:{behavior}` — form-scoped behaviors (`preserve`, `disable-with`, `action`, `no-intercept`)
- `lvt-nav:{behavior}` — navigation-scoped behaviors (`no-intercept`)
- `lvt-mod:{modifier}` — event-handling modifiers (`debounce`, `throttle`)

### Backward-compat shims

The legacy `lvt-no-intercept` attribute is recognized on both `<a>` links and `<form>`
elements via a shared shim in `utils/legacy-attr.ts`. Apps that upgrade the client
without renaming all templates in lockstep keep working. The first time a legacy
attribute is encountered the client logs a one-time deprecation warning so app authors
can find call-sites to migrate. **The shim will be removed in v0.9.0** — migrate to
`lvt-nav:no-intercept` (links) and `lvt-form:no-intercept` (forms) before then.

For the full design rationale, see the [attribute-reduction proposal](https://github.com/livetemplate/livetemplate/blob/main/docs/archive/proposals/attribute-reduction-proposal.md) in the server repo.

## [v0.8.40] - 2026-05-02

### Changes

- fix: always run fire-on-change directive scans (#107) (#114) (dff1765)



## [v0.8.39] - 2026-05-02

### Changes

- feat: per-op targeted DOM mutation for range diff ops (#107) (#108) (8f34384)



## [v0.8.38] - 2026-04-28

### Changes

- feat: HTML5 drag-and-drop event support (#101) (#106) (54ebdec)



## [v0.8.37] - 2026-04-28

### Changes

- fix(directives): remove empty style attr after highlight cleanup (#105) (187de33)



## [v0.8.36] - 2026-04-28

### Changes

- feat: lvt-scroll-away top edge for scroll-to-top buttons (#103) (661b8c2)



## [v0.8.35] - 2026-04-27

### Changes

- feat: reconnect WebSocket on visibility change (iOS background fix) (#99) (ef57b41)



## [v0.8.34] - 2026-04-22

### Changes

- fix(release): use explicit refspec to update tracking ref before sync check (#98) (51b5510)
- feat: data-lvt-target for scroll effects + lvt-scroll-away visibility toggle (#94) (860861b)



## [v0.8.33] - 2026-04-20

### Changes

- fix(morphdom): allow child updates inside open dialogs (#93) (ae78517)
- refactor(observer): replace scroll-sentinel id with lvt-scroll-sentinel attribute (#92) (e8666db)



## [v0.8.32] - 2026-04-20

### Changes

- fix(ws): detach handlers before closing socket on disconnect (#91) (f38891d)



## [v0.8.31] - 2026-04-20

### Changes

- fix(morphdom): preserve datalist while connected input is focused (#85) (ef9edea)



## [v0.8.30] - 2026-04-19

### Changes

- feat: hash-driven element activation for deep-linking (#86) (c85d36c)



## [v0.8.29] - 2026-04-18

### Changes

- fix(release): prompt before releasing with un-pushed local commits (54e5b08)
- fix(release): auto-switch to main before releasing (81d3c75)
- fix(morphdom): preserve checkbox/radio checked state across updates (#81) (ab879f7)
- Revert "fix(morphdom): preserve checkbox/radio checked state across updates" (adc9e55)
- fix(morphdom): preserve checkbox/radio checked state across updates (0d791e0)



## [v0.8.28] - 2026-04-18

### Changes

- fix(checkbox): send array of values for multiple same-name checkboxes (#78) (2bca20e)
- chore(release): v0.8.27 (72a925f)
- fix(link-interceptor): fix popstate back/forward navigation regression (053a6b7)



## [v0.8.27] - 2026-04-17

### Changes

- fix(link-interceptor): fix popstate back/forward navigation regression (053a6b7)



## [v0.8.26] - 2026-04-17

### Changes

- feat: lvt-ignore attributes, __navigate__ SPA nav, DOMParser script fix (#72) (966d65d)




### Added

- `lvt-ignore` attribute: morphdom escape hatch that skips an element and its entire subtree during diff (equivalent to Phoenix LiveView's `phx-update="ignore"`). Checked on `fromEl` (live DOM) so both server templates and client JS can use it. Use `data-lvt-force-update` on the server's version to bypass and resume diffing.
- `lvt-ignore-attrs` attribute: morphdom escape hatch that preserves user-managed attributes (e.g. `open` on `<details>`) while still diffing children. Checked on `fromEl` for consistency with `lvt-ignore`. Use `data-lvt-force-update` to bypass.
- In-band `__navigate__` SPA navigation: same-pathname link clicks send `{action:"__navigate__", data:<params>}` over the existing WebSocket instead of fetching new HTML. Requires server-side support (livetemplate/livetemplate#344).
- DOMParser fallback in `updateDOM`: HTML containing `<script>` tags is now parsed via `DOMParser` to avoid a Chrome `innerHTML` bug that creates phantom duplicate DOM nodes after script tags.

### Breaking Changes

- **Cross-pathname same-handler navigation now always reconnects.** Previously, if two routes shared the same `data-lvt-id`, navigating between them would do an in-place DOM swap without reconnecting. This fast path has been removed; all cross-pathname navigations (regardless of handler ID) now trigger a full WebSocket reconnect. This is the correct behavior — same-ID across paths means two distinct routes, and `sendNavigate` cannot express a path change. **If your app shares a `data-lvt-id` across routes, expect a reconnect flash where there was none before.**

### Deployment note

The `__navigate__` in-band action is a no-op on server versions before livetemplate/livetemplate#344. Deploy the server update before or simultaneously with this client version to avoid same-pathname link clicks sending an unrecognized WebSocket action.

## [v0.8.25] - 2026-04-15

### Changes

- fix(ci): upgrade npm in publish workflow for OIDC trusted publishing (74bd7c5)



## [v0.8.24] - 2026-04-15

### Changes

- chore: gitignore .claude/scheduled_tasks.lock (28e30e7)
- ci: publish to npm via OIDC trusted publishing (#71) (9053e38)



## [v0.8.23] - 2026-04-14

### Changes

- fix: cross-handler SPA nav, infinite scroll race, animation cleanup (#69) (e40f4b1)



## [v0.8.22] - 2026-04-13

### Changes

- fix: cross-handler SPA navigation, navigation edge cases, and Tier 1 file uploads (#58) (798ca90)



## [v0.8.21] - 2026-04-11

### Changes

- feat: polyfill command/commandfor for cross-browser dialog support (#57) (565176c)



## [v0.8.20] - 2026-04-10

### Changes

- feat: extend livetemplate.css with shared utilities and chat styles (#54) (c12e1e8)



## [v0.8.19] - 2026-04-05

### Changes

- feat: add data-lvt-target for cross-element targeting in lvt-el: methods (#53) (89aa203)




### Added

- feat: `data-lvt-target` attribute for cross-element targeting — `lvt-el:` methods can now operate on a different element via `#id` or `closest:selector`

## [v0.8.18] - 2026-04-05

### Changes

- chore(release): v0.8.17 (d6b41a4)
- feat: extend lvt-el: to support native DOM event triggers (#49) (ddf92c2)
- fix: form.name DOM shadowing + skip File objects in FormData parsing (58cf0c2)




### Added

- feat: `lvt-el:{method}:on:{event}` now supports any native DOM event as trigger (click, focusin, focusout, mouseenter, mouseleave, keydown, etc.) — no server round-trip, CSP-safe
- feat: `lvt-fx:{effect}:on:{event}` supports DOM event triggers (e.g., `lvt-fx:highlight:on:click="flash"`) and lifecycle triggers (e.g., `lvt-fx:highlight:on:success="flash"`)

## [v0.8.17] - 2026-04-05

### Changes

- fix: form.name DOM shadowing + skip File objects in FormData parsing (58cf0c2)


## [v0.8.16] - 2026-04-04

### Changes




## [v0.8.15] - 2026-04-04

### Changes

- feat: Tier 1 file uploads — HTTP fetch for forms with file inputs (387e2fe)



## [v0.8.14] - 2026-04-04

### Changes

- fix: lvt-form:action routing, lvt-nav:no-intercept, unreserve action field (#45) (6598832)



## [v0.8.13] - 2026-04-04

### Changes

- Phase 1A: Client attribute reduction — generic event router + removals (#44) (5328b85)



## [v0.8.12] - 2026-04-02

### Changes

- feat: add client-side toast directive (#42) (5f3a1e2)



## [v0.8.10] - 2026-03-30

### Changes

- feat: auto-wire Change() for <select> elements & fix cursor reset (#40) (b2ddc56)



## [v0.8.9] - 2026-03-30

### Changes

- fix: harden release script with clean build and verification (#37) (b2b59e4)
- fix: pull latest from remote before releasing (#36) (74d6f74)



## [v0.8.8] - 2026-03-29

### Changes




## [v0.8.7] - 2026-03-27

### Changes

- feat: formless standalone button support (#29) (55c4dca)
- feat: implement Change() auto-inference client support (#25) (64476eb)
- feat: auto-intercept forms for progressive complexity (#23) (b4b9672)
- fix: use wss:// for WebSocket on HTTPS pages (#22) (398f752)



## [v0.8.6] - 2026-03-26

### Changes

- fix: use current branch name in release script instead of hardcoded main (97c79ec)
- feat: implement Change() auto-inference client support (#25) (64476eb)
- feat: auto-intercept forms for progressive complexity (#23) (b4b9672)
- fix: use wss:// for WebSocket on HTTPS pages (#22) (398f752)



## [v0.8.5] - 2026-03-25

### Changes

- feat: auto-intercept forms for progressive complexity (#23) (b4b9672)
- fix: use wss:// for WebSocket on HTTPS pages (#22) (398f752)



## [v0.8.4] - 2026-03-14

### Changes




## [v0.8.3] - 2026-02-27

### Changes

- chore: upgrade Go to 1.26 in CI workflows (#21) (dcf15f7)



## [v0.8.2] - 2026-02-02

### Changes

- fix: use deep merge for update operations to preserve statics (#20) (a71c25d)
- fix: preserve large integers as strings to prevent precision loss (#19) (8c13758)
- feat: support auto-generated _k keys in range item matching (#18) (5d5f727)



## [v0.8.0] - 2026-01-18

### Changes




## [v0.7.12] - 2026-01-10

### Changes

- fix(event-delegation): debounce captures latest input value (3d5b5e9)
- fix(client): skip debounce for search event (clear button) (35adeb7)
- fix(client): handle search event for input type="search" clear button (9afc00e)



## [v0.7.11] - 2026-01-05

### Changes

- fix(tree-renderer): handle range→non-range transitions in deepMergeTreeNodes (#16) (f95a08b)



## [v0.7.10] - 2026-01-04

### Changes

- feat(modal): add data-modal-close-action attribute support (#15) (c8321b3)
- fix(ci): increase max-turns and simplify review prompt (bba2fe7)
- fix(ci): use stable claude-code-action v1 with correct inputs (eb2d2e4)
- feat(modal): add data-modal-close-action attribute support (8bf64f4)
- fix(ci): use correct input parameter for claude-code-action (50c8a1f)



## [v0.7.9] - 2026-01-03

### Changes

- fix(release): sync with full core library version (9d5be47)
- fix(modal): simplify modal close button handling (#14) (404b210)



## [v0.7.7] - 2025-12-26

### Changes

- fix: query params in WebSocket URL + password field handling (#13) (42604a6)



## [v0.7.4] - 2025-12-23

### Changes

- add .npmrc (0e1ef6e)



## [v0.7.3] - 2025-12-22

### Changes

- fix: support heterogeneous range items with per-item statics (#12) (badad08)
- fix: handle plain data objects gracefully in tree renderer (#11) (c64fb24)
- feat: client updates for livepage features (#10) (cb6af54)
- fix: apply differential ops to existing range structures (#9) (50a3ebc)
- fix: handle objects with only numeric keys in renderValue (#8) (b1c7827)
- feat: add lvt-focus-trap and lvt-autofocus attributes (#7) (7b14402)
- feat: add reactive attributes for action lifecycle events (#6) (46e2065)



## [v0.7.2] - 2025-12-20

### Changes

- fix: support heterogeneous range items with per-item statics (#12)
- fix: handle plain data objects gracefully in tree renderer (#11) (c64fb24)
- feat: client updates for livepage features (#10) (cb6af54)
- fix: apply differential ops to existing range structures (#9) (50a3ebc)
- fix: handle objects with only numeric keys in renderValue (#8) (b1c7827)
- feat: add lvt-focus-trap and lvt-autofocus attributes (#7) (7b14402)
- feat: add reactive attributes for action lifecycle events (#6) (46e2065)



## [v0.7.1] - 2025-12-14

### Changes

- fix: apply differential ops to existing range structures (#9) (50a3ebc)
- fix: handle objects with only numeric keys in renderValue (#8) (b1c7827)
- feat: add lvt-focus-trap and lvt-autofocus attributes (#7) (7b14402)
- feat: add reactive attributes for action lifecycle events (#6) (46e2065)



## [v0.7.0] - 2025-12-10

### Changes




## [v0.7.0] - 2025-12-10

### Changes

- feat: add lvt-focus-trap and lvt-autofocus attributes (#7) (7b14402)
- feat: add reactive attributes for action lifecycle events (#6) (46e2065)



## [v0.4.1] - 2025-11-27

### Changes

- feat: improve test coverage from 38% to 60% (#4) (9755643)
- Add Claude Code GitHub Workflow (#5) (79e3d0b)



## [v0.4.0] - 2025-11-22

### Changes

- fix: use numeric constant instead of WebSocket.OPEN (#3) (6462ccb)
- fix(upload): clear file input after successful upload to prevent duplicate uploads (af6f7aa)
- feat(upload): implement AutoUpload config and form submit trigger (b77e1ff)


Initial release of @livetemplate/client as a standalone package.

### Features

- TypeScript client for LiveTemplate tree-based updates
- WebSocket transport for real-time updates
- DOM morphing with morphdom
- Focus management and form lifecycle
- Event delegation
- Modal management
