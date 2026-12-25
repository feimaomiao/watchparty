// ---- Settings: the chat's own parts of the room's Settings sheet (home/side.tsx) ----
// Chat: how it sits, what shows over the video, when the dock's buttons hide. Call: how its video sits
// and, in a call, its people and quality. Devices: microphone, camera, speaker. They are parts of the
// sheet, under "This browser" after Downloads (window.__wpHost.settingsSlot), drawn while the sheet is
// up (the wp-settings event), and the dock's ⚙ opens the sheet at one of them (openSettings). Your name
// and color are the sheet's own You.
export function setPart(id: string, name: string, icon: string, html: string): string {
  return (
    '<section id="wp-set-' +
    id +
    '" class="wp-set-part wp-ovset" data-jump="' +
    name +
    '" data-icon="' +
    icon +
    '" data-group="This browser" aria-labelledby="wp-set-' +
    id +
    '-h"><h3 id="wp-set-' +
    id +
    '-h">' +
    name +
    '</h3>' +
    html +
    '</section>'
  );
}
// A setting: its name (and at most one short line about it) at the left, its control at the right
// (room.css .wp-set-item). `attr`: the row's own attributes.
export function setItem(name: string, note: string, control: string, attr?: string): string {
  return (
    '<div class="wp-set-item"' +
    (attr ? ' ' + attr : '') +
    '><span class="wp-set-name">' +
    name +
    (note ? '<small>' + note + '</small>' : '') +
    '</span>' +
    control +
    '</div>'
  );
}
// ...one that is on or off: all of the row is its tick's label
export function setTick(name: string, note: string, hook: string, attr?: string): string {
  return (
    '<label class="wp-set-item"' +
    (attr ? ' ' + attr : '') +
    '><span class="wp-set-name">' +
    name +
    (note ? '<small>' + note + '</small>' : '') +
    '</span><input type="checkbox" data-wp="' +
    hook +
    '"></label>'
  );
}
// ...one of a few: [value, text, tooltip] each
export type Choice = [value: string, text: string, tooltip?: string];
export function setSeg(hook: string, label: string, opts: Choice[]): string {
  return (
    '<div class="wp-lay-seg" role="radiogroup" aria-label="' +
    label +
    '" data-wp="' +
    hook +
    '">' +
    opts
      .map(function (o) {
        return (
          '<button type="button" role="radio" data-mode="' +
          o[0] +
          '"' +
          (o[2] ? ' title="' + o[2] + '"' : '') +
          '>' +
          o[1] +
          '</button>'
        );
      })
      .join('') +
    '</div>'
  );
}
