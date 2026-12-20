import { QueryCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { tenantGeoCell, validCell, validPoint } from '../../shared/nearby-rules.js';
export const nearbySchema = z.object({ cells: z.array(z.string().max(12).refine(validCell)).min(1).max(64), cursor: z.string().max(8000).optional() }).strict().refine(v => new Set(v.cells).size === v.cells.length, 'Duplicate nearby areas.');
const keySchema = z.object({ copyId: z.string().min(1).max(100), geoCell: z.string().min(1).max(300), createdAt: z.string().min(1).max(60) }).strict();
const cursorSchema = z.object({ cells: z.array(z.string()).min(1).max(64), index: z.number().int().min(0).max(63), key: keySchema.optional() }).strict();
export async function nearbyCandidates(db: DynamoDBDocumentClient, table: string, tenant: string, body: unknown) {
  const input = nearbySchema.parse(body); const cells = [...input.cells].sort();
  let index = 0; let key: z.infer<typeof keySchema> | undefined;
  if (input.cursor) {
    try {
      const cursor = cursorSchema.parse(JSON.parse(Buffer.from(input.cursor, 'base64url').toString()));
      if (JSON.stringify(cursor.cells) !== JSON.stringify(cells) || cursor.index >= cells.length || (cursor.key && cursor.key.geoCell !== tenantGeoCell(tenant, cells[cursor.index]))) throw new Error('Invalid cursor');
      index = cursor.index; key = cursor.key;
    } catch { throw new Error('INVALID_NEARBY_CURSOR'); }
  }
  const books: Record<string, any>[] = [];
  while (index < cells.length && books.length < 24) {
    const page = await db.send(new QueryCommand({ TableName: table, IndexName: 'geoCell-createdAt', KeyConditionExpression: 'geoCell = :cell', ExpressionAttributeValues: { ':cell': tenantGeoCell(tenant, cells[index]) }, ScanIndexForward: false, Limit: 24 - books.length, ExclusiveStartKey: key }));
    books.push(...(page.Items ?? []).filter(book => book.campusId === tenant && validPoint(book.geoPoint)));
    if (page.LastEvaluatedKey) { key = keySchema.parse(page.LastEvaluatedKey); if (books.length >= 24) break; }
    else { index++; key = undefined; }
  }
  return { books, nextCursor: index < cells.length ? Buffer.from(JSON.stringify({ cells, index, ...(key ? { key } : {}) })).toString('base64url') : undefined };
}
