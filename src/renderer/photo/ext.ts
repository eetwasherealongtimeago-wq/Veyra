/** The photo document file type. */
export const PHOTO_EXT = 'veyraphoto';
export const PHOTO_FILTERS = [{ name: 'Veyra photo', extensions: [PHOTO_EXT] }];
export const isPhotoPath = (p: string | null | undefined) => !!p && p.toLowerCase().endsWith(`.${PHOTO_EXT}`);
