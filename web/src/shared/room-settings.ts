// The settings of this browser that are one room's alone (host().pref keeps them so): everything else is every room's.
const ROOM_SETTING =
  /^(?:wp_lc_(?:ahead|stream_share|quality|play)$|wp_lc_lang:|wp_lc_whole:|wp_room_(?:bitrate$|theme$|audio_|sub_))/;

export const roomSetting = (key: string): boolean => ROOM_SETTING.test(key);
