// Client-side guard for the product image upload in pages/admin/products.js.
// The upload endpoint (/api/upload/product-images) is an external container,
// so the browser must not forward files that were never meant to be images:
// only an allow-list of image MIME types, a per-file size cap and a cap on
// the number of files per upload pass through.

export const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
];

export const MAX_IMAGE_FILE_SIZE = 5 * 1024 * 1024; // 5 MB per file
export const MAX_IMAGE_FILE_COUNT = 10; // per upload

/**
 * Validate a list of selected files for image upload.
 * @param {Array<{ name?: string, type?: string, size?: number }>} files
 * @returns {string[]} human-readable problems; empty array means the files
 *   are safe to append to the upload Form.
 */
export function validateImageFiles(files) {
  const errors = [];
  const list = Array.from(files || []);

  if (list.length > MAX_IMAGE_FILE_COUNT) {
    errors.push(
      `Too many files — upload at most ${MAX_IMAGE_FILE_COUNT} images at a time (got ${list.length}).`
    );
  }

  const maxMb = MAX_IMAGE_FILE_SIZE / (1024 * 1024);
  list.forEach((file) => {
    const name = file.name || 'file';
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      errors.push(
        `${name} is not a supported image type — allowed: ${ALLOWED_IMAGE_TYPES.join(', ')}.`
      );
    }
    if (typeof file.size !== 'number' || file.size > MAX_IMAGE_FILE_SIZE) {
      errors.push(`${name} is larger than the ${maxMb} MB limit.`);
    }
  });

  return errors;
}
