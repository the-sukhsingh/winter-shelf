import { notificationAwareClient, handlePreferences } from './notification-preferences.js';
import { handleWaitlist } from './waitlist.js';
import { randomUUID } from 'node:crypto';
import { handleAlerts } from './alerts.js';
import type { APIGatewayProxyHandlerV2WithJWTAuthorizer } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ZodError } from 'zod';
import { bookSchema, profileSchema, uploadSchema, ownedPhotoKey, encodeCursor, decodeCursor } from './validation.js';
import { handleJourney } from './journey.js';
import { handleWishes } from './wishes.js';
import { bookTitleKey } from '../../shared/wishlist-rules.js';
import { handleLoans, LoanError, isLoanConflict } from './loans.js';

import { locationKeys, locationPart } from '../../shared/location-rules.js';
import { browseSchema, locationSchema } from './validation.js';
import { geocodeBookLocation } from './book-geocoding.js';
import { nearbyCandidates } from './nearby.js';
import { geoCell, tenantGeoCell } from '../../shared/nearby-rules.js';
const db = notificationAwareClient(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), {users:process.env.USERS_TABLE!,campusId:process.env.CAMPUS_ID!,alerts:process.env.ALERTS_TABLE,matches:process.env.NOTIFICATIONS_TABLE});
const s3 = new S3Client({});
const users = process.env.USERS_TABLE!;
const books = process.env.BOOKS_TABLE!;
const loans = process.env.LOANS_TABLE!;
const bucket = process.env.PHOTOS_BUCKET!;
const campusId = process.env.CAMPUS_ID!;
const response = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const maxPhotoBytes = 5 * 1024 * 1024;
async function withPhoto(item: Record<string, any>) {
  const { waitlistOffer: _offer, waitlistPending: _pending, waitlistRevision: _revision, geoCell: _cell, ...safe } = item;
  return { ...safe, waitlistHeld: !!(_offer || _pending), photoUrl: item.photoKey ? await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: item.photoKey }), { expiresIn: 900 }) : undefined };
}
export const handler: APIGatewayProxyHandlerV2WithJWTAuthorizer = async event => {
  const userId = event.requestContext.authorizer?.jwt?.claims?.sub;
  if (typeof userId !== 'string') return response(401, { message: 'Please sign in.' });
  try {
    const method = event.requestContext.http.method;
    const route = event.routeKey;
    let body: unknown = {};
    if (event.body) {
      if (event.body.length > 20000) return response(413, { message: 'Request too large.' });
      try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body); }
      catch { return response(400, { message: 'Invalid JSON body.' }); }
    }
    if (route === 'GET /me/notification-preferences' || route === 'PUT /me/notification-preferences') return response(200,await handlePreferences(route,body,userId,db,{users,campusId}));
    if (route.includes('/waitlist')) {
      const result = await handleWaitlist(event, body, userId, db, { waitlist: process.env.WAITLIST_TABLE!, books, loans, users, campusId });
      return response(result.statusCode, result.data);
    }
    if (route.includes('/alerts')) {
      const result = await handleAlerts(event, userId, db, { alerts: process.env.ALERTS_TABLE!, loans, books, waitlist: process.env.WAITLIST_TABLE!, campusId });
      return response(result.statusCode, result.data);
    }
    if (route.endsWith('/journey') || route.endsWith('/journey-note')) {
      const result = await handleJourney(event, body, userId, db, { books, loans, journey: process.env.JOURNEY_TABLE!, campusId });
      if (result) return response(result.statusCode, result.data);
    }
    if (route.includes('/wishes') || route.includes('/notifications')) {
      const result = await handleWishes(event, body, userId, db, { users, books, wishes: process.env.WISHES_TABLE!, notifications: process.env.NOTIFICATIONS_TABLE!, campusId });
      if (result) return response(result.statusCode, result.data);
    }
    if (route.includes('/loans') || route === 'GET /me/incoming') {
      const result = await handleLoans(event, body, userId, db, { users, books, loans, journey: process.env.JOURNEY_TABLE!, alerts: process.env.ALERTS_TABLE!, waitlist: process.env.WAITLIST_TABLE!, campusId });
      if (result) return response(result.statusCode, result.data);
    }
    if (route === 'GET /me') {
      const result = await db.send(new GetCommand({ TableName: users, Key: { userId }, ConsistentRead: true }));
      return response(200, { profile: result.Item ?? null });
    }
    if (route === 'PUT /me') {
      const input = profileSchema.parse(body);
      const saved = await db.send(new UpdateCommand({TableName:users,Key:{userId},UpdateExpression:'SET #location = :location, displayName = :name, campusId = :campus, createdAt = if_not_exists(createdAt, :now)',ConditionExpression:'attribute_not_exists(userId) OR campusId = :campus',ExpressionAttributeNames:{'#location':'location'},ExpressionAttributeValues:{':location':input.location,':name':input.displayName,':campus':campusId,':now':new Date().toISOString()},ReturnValues:'ALL_NEW'}));
      return response(200, { profile: saved.Attributes });
    }
    if (route === 'POST /uploads/presign') {
      const { contentType } = uploadSchema.parse(body);
      const key = `users/${userId}/${randomUUID()}.${contentType.split('/')[1]}`;
      const upload = await createPresignedPost(s3, {
        Bucket: bucket, Key: key, Expires: 300,
        Fields: { 'Content-Type': contentType },
        Conditions: [['content-length-range', 1, maxPhotoBytes], ['eq', '$Content-Type', contentType]],
      });
      return response(200, { key, ...upload });
    }
    if (route === 'POST /books/nearby') {
      try { const page = await nearbyCandidates(db, books, campusId, body); return response(200, { ...page, books: await Promise.all(page.books.map(withPhoto)) }); }
      catch (error) { if (error instanceof Error && error.message === 'INVALID_NEARBY_CURSOR') return response(400, {message:'Invalid nearby page cursor. Refresh nearby books.'}); throw error; }
    }
    if (route === 'PUT /books/{copyId}/location') {
      const location = locationSchema.parse(body);
      const keys = locationKeys(campusId, location);
      const point = await geocodeBookLocation(location);
      const result = await db.send(new UpdateCommand({ TableName: books, Key: { copyId: event.pathParameters?.copyId ?? '' },
        UpdateExpression: 'SET #location = :location, stateKey = :state, cityKey = :city, areaKey = :area' + (point ? ', geoPoint = :point, geoCell = :cell' : ' REMOVE geoPoint, geoCell'),
        ConditionExpression: 'ownerId = :user AND campusId = :campus AND #status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistOffer) AND attribute_not_exists(waitlistPending)',
        ExpressionAttributeNames: { '#location': 'location', '#status': 'status' },
        ExpressionAttributeValues: { ...(point ? {':point':point, ':cell':tenantGeoCell(campusId,geoCell(point))} : {}), ':location': location, ':state': keys.stateKey, ':city': keys.cityKey, ':area': keys.areaKey, ':user': userId, ':campus': campusId, ':available': 'AVAILABLE' }, ReturnValues: 'ALL_NEW' }));
      return response(200, { book: await withPhoto(result.Attributes!) });
    }
    if (route === 'POST /books') {
      const input = bookSchema.parse(body);
      const profile = await db.send(new GetCommand({ TableName: users, Key: { userId }, ConsistentRead: true }));
      if (!profile.Item) return response(409, { message: 'Create your profile before listing a book.' });
      if (input.photoKey) {
        if (!ownedPhotoKey(input.photoKey, userId)) return response(403, { message: 'This photo does not belong to you.' });
        try {
          const photo = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: input.photoKey }));
          if (!photo.ContentLength || photo.ContentLength > maxPhotoBytes || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.ContentType ?? '')) return response(400, { message: 'Photo must be a JPEG, PNG, or WebP under 5 MB.' });
        } catch (error) {
          if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return response(400, { message: 'Upload your photo before publishing.' });
          throw error;
        }
      }
      const location = locationSchema.parse(input.location ?? profile.Item.location);
      const point = await geocodeBookLocation(location);
      const item = { ...input, ...(point ? {geoPoint:point,geoCell:tenantGeoCell(campusId,geoCell(point))} : {}), location, ...locationKeys(campusId, location), titleKey: bookTitleKey(campusId, input.title), ownerId: userId, ownerName: profile.Item.displayName, campusId, status: 'AVAILABLE', createdAt: new Date().toISOString() };
      await db.send(new PutCommand({ TableName: books, Item: item, ConditionExpression: 'attribute_not_exists(copyId)' }));
      return response(201, { book: await withPhoto(item) });
    }
    if (route === 'GET /books' || route === 'GET /me/books') {
      const mine = route === 'GET /me/books';
      let cursor: Record<string, string> | undefined;
      try { cursor = decodeCursor(event.queryStringParameters?.cursor); }
      catch { return response(400, { message: 'Invalid page cursor.' }); }
      const params = event.queryStringParameters ?? {};
      const scope = !mine && params.state ? browseSchema.parse({ state: params.state, city: params.city, area: params.area }) : undefined;
      if (!mine && !scope) return response(400, { message: 'Choose a state and optionally a city or area to browse.' });
      const field = mine ? 'ownerId' : 'stateKey';
      const value = mine ? userId : locationKeys(campusId, { state: scope!.state, city: scope!.city ?? '' }).stateKey;
      if (cursor && (cursor[field] !== value || !cursor.copyId || !cursor.createdAt || Object.keys(cursor).some(key => ![field, 'copyId', 'createdAt'].includes(key)))) return response(400, { message: 'Invalid page cursor.' });
      const filters = scope ? [scope.city ? 'cityKey = :city' : '', scope.area ? 'areaKey = :area' : ''].filter(Boolean) : [];
      const result = await db.send(new QueryCommand({
        TableName: books, IndexName: `${field}-createdAt`, KeyConditionExpression: '#field = :value',
        ExpressionAttributeNames: { '#field': field }, ExpressionAttributeValues: { ':value': value, ...(scope?.city ? { ':city': locationPart(scope.city) } : {}), ...(scope?.area ? { ':area': locationPart(scope.area) } : {}) },
        ...(filters.length ? { FilterExpression: filters.join(' AND ') } : {}),
        ScanIndexForward: false, Limit: 24, ExclusiveStartKey: cursor,
      }));
      return response(200, { books: await Promise.all((result.Items ?? []).map(withPhoto)), nextCursor: encodeCursor(result.LastEvaluatedKey) });
    }
    if (route === 'GET /books/{copyId}' && method === 'GET') {
      const result = await db.send(new GetCommand({ TableName: books, Key: { copyId: event.pathParameters?.copyId ?? '' }, ConsistentRead: true }));
      if (!result.Item || result.Item.campusId !== campusId) return response(404, { message: 'Book not found.' });
      return response(200, { book: await withPhoto(result.Item) });
    }
    return response(404, { message: 'Route not found.' });
  } catch (error) {
    if (error instanceof LoanError) return response(error.statusCode, { message: error.message });
    if (isLoanConflict(error) && event.routeKey === 'POST /loans/{loanId}/journey-note') return response(409, { message: 'Your reader note changed while saving. Refresh requests before trying again.' });
    if (isLoanConflict(error)) return response(409, { message: 'The request or copy changed while you were acting. Refresh and try again; another request may have reserved this copy.' });
    if (error instanceof ZodError) return response(400, { message: error.issues[0]?.message ?? 'Invalid input.' });
    if ((error as Error).name === 'ConditionalCheckFailedException' && event.routeKey === 'PUT /books/{copyId}/location') return response(409, { message: 'Only the owner can update the location of an available copy without a reservation or waitlist hold.' });
    if ((error as Error).name === 'ConditionalCheckFailedException') return response(409, { message: 'This listing already exists. Refresh your shelf.' });
    console.error('API request failed', { requestId: event.requestContext.requestId, errorName: (error as Error).name });
    return response(500, { message: 'Something went wrong. Please try again.' });
  }
};
