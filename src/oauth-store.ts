import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

/**
 * Key/value persistence for the OAuth broker. Every record expires: `expiresAt` (seconds since epoch)
 * doubles as the DynamoDB TTL, and reads ignore records past it because TTL deletion is lazy.
 */
export interface OAuthStore {
  get<T extends object>(key: string): Promise<T | undefined>;
  put(key: string, value: object, expiresAt: number): Promise<void>;
  /** Writes only when the stored record's `version` equals `expectedVersion`; returns whether it did. */
  putIfVersion(key: string, value: { version: number }, expiresAt: number, expectedVersion: number): Promise<boolean>;
  /** Reads and deletes atomically, so single-use codes and rotating refresh tokens cannot be replayed. */
  take<T extends object>(key: string): Promise<T | undefined>;
  delete(key: string): Promise<void>;
}

interface Item {
  pk: string;
  ttl: number;
  value: object;
}

export class DynamoOAuthStore implements OAuthStore {
  private readonly client: DynamoDBDocumentClient;

  constructor(
    private readonly tableName: string,
    client = new DynamoDBClient({}),
  ) {
    this.client = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  async get<T extends object>(key: string): Promise<T | undefined> {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: key }, ConsistentRead: true }),
    );
    return live<T>(Item as Item | undefined);
  }

  async put(key: string, value: object, expiresAt: number): Promise<void> {
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: { pk: key, ttl: expiresAt, value } }));
  }

  async putIfVersion(
    key: string,
    value: { version: number },
    expiresAt: number,
    expectedVersion: number,
  ): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: { pk: key, ttl: expiresAt, value },
          ConditionExpression: '#value.#version = :expected',
          ExpressionAttributeNames: { '#value': 'value', '#version': 'version' },
          ExpressionAttributeValues: { ':expected': expectedVersion },
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  }

  async take<T extends object>(key: string): Promise<T | undefined> {
    const { Attributes } = await this.client.send(
      new DeleteCommand({ TableName: this.tableName, Key: { pk: key }, ReturnValues: 'ALL_OLD' }),
    );
    return live<T>(Attributes as Item | undefined);
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteCommand({ TableName: this.tableName, Key: { pk: key } }));
  }
}

function live<T>(item: Item | undefined): T | undefined {
  if (!item || item.ttl <= Math.floor(Date.now() / 1000)) return undefined;
  return item.value as T;
}
