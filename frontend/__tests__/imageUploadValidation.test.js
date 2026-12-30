import {
  validateImageFiles,
  ALLOWED_IMAGE_TYPES,
  MAX_IMAGE_FILE_SIZE,
  MAX_IMAGE_FILE_COUNT,
} from '../utils/imageUploadValidation';

const makeFile = (name, type, size) => ({ name, type, size });

describe('validateImageFiles (product image upload guard)', () => {
  test('accepts allowed image types within the size limit', () => {
    const files = [
      makeFile('a.jpg', 'image/jpeg', 1024),
      makeFile('b.png', 'image/png', MAX_IMAGE_FILE_SIZE), // exactly at the cap is fine
      makeFile('c.webp', 'image/webp', 2048),
      makeFile('d.gif', 'image/gif', 512),
    ];
    expect(validateImageFiles(files)).toEqual([]);
  });

  test('rejects non-image MIME types', () => {
    const errors = validateImageFiles([
      makeFile('payload.exe', 'application/x-msdownload', 1024),
      makeFile('notes.txt', 'text/plain', 1024),
      makeFile('no-type', '', 1024),
    ]);
    expect(errors.length).toBe(3);
    errors.forEach((message) => {
      expect(message).toMatch(/not a supported image type/);
    });
  });

  test('rejects files over the size limit', () => {
    const errors = validateImageFiles([
      makeFile('huge.jpg', 'image/jpeg', MAX_IMAGE_FILE_SIZE + 1),
    ]);
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatch(/larger than the .* MB limit/);
  });

  test('rejects more files than the count limit', () => {
    const many = Array.from({ length: MAX_IMAGE_FILE_COUNT + 1 }, (_, i) =>
      makeFile(`img-${i}.jpg`, 'image/jpeg', 1024)
    );
    const errors = validateImageFiles(many);
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatch(/Too many files/);
  });

  test('reports every allowed type in the rejection message', () => {
    const errors = validateImageFiles([makeFile('bad.svg', 'image/svg+xml', 1024)]);
    expect(errors[0]).toContain(ALLOWED_IMAGE_TYPES.join(', '));
  });

  test('empty selection is valid (handler returns before uploading)', () => {
    expect(validateImageFiles([])).toEqual([]);
  });
});
