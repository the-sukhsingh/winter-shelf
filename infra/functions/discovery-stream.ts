import { notificationAwareClient } from './notification-preferences.js';
import type { DynamoDBStreamHandler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { matchBook, type DiscoveryConfig } from './wishes.js';
const db = notificationAwareClient(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), {users:process.env.USERS_TABLE!,campusId:process.env.CAMPUS_ID!,alerts:process.env.ALERTS_TABLE,matches:process.env.NOTIFICATIONS_TABLE});
const config = { books: process.env.BOOKS_TABLE!, users: process.env.USERS_TABLE!, wishes: process.env.WISHES_TABLE!, notifications: process.env.NOTIFICATIONS_TABLE!, campusId: process.env.CAMPUS_ID! } satisfies DiscoveryConfig;
export const handler: DynamoDBStreamHandler = async event => {
  const failures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    if (!['INSERT', 'MODIFY'].includes(record.eventName ?? '')) continue;
    try {
      const copyId = record.dynamodb?.Keys?.copyId?.S;
      if (!copyId) continue;
      const book = (await db.send(new GetCommand({ TableName: config.books, Key: { copyId }, ConsistentRead: true }))).Item;
      if (book) await matchBook(db, config, book);
    } catch { failures.push({ itemIdentifier: record.dynamodb!.SequenceNumber! }); }
  }
  return { batchItemFailures: failures };
};
