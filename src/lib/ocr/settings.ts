/** How Tesseract is run for receipts: the browser (engine.ts) and the OCR tests share these. */

export const OCR_LANGUAGE = 'eng'
/** The LSTM engine alone (OEM 1): the model Pocky ships is built for it. */
export const OCR_ENGINE_MODE = 1
export const OCR_PARAMETERS = {
  // The receipt as one block of text (PSM 6), so each row stays together.
  tessedit_pageseg_mode: '6',
  // The gaps between columns are kept, which helps tell a name from its numbers.
  preserve_interword_spaces: '1',
  // Photos carry no useful resolution; this stops Tesseract guessing (and warning).
  user_defined_dpi: '300',
} as const
/** Straightens a photo taken at a slight angle. */
export const OCR_RECOGNIZE_OPTIONS = { rotateAuto: true } as const
export const OCR_OUTPUT = { text: true, blocks: true } as const
