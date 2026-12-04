import { BadRequestException } from '@nestjs/common';

/**
 * A 400 that names the field it is about, with a sentence written for the
 * person at the desk:
 *
 *   { statusCode: 400, message: sentence, errors: { [field]: sentence } }
 *
 * The web app shows `errors[field]` beside the input it belongs to.
 */
export function fieldError(field: string, sentence: string): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    message: sentence,
    errors: { [field]: sentence },
  });
}
