export type TasteErrorCode = 'INVALID_INPUT' | 'NOT_FOUND';

export class TasteError extends Error {
  constructor(
    message: string,
    public readonly code: TasteErrorCode,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'TasteError';
  }
}
