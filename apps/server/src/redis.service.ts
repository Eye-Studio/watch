import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createClient, RedisClientType } from 'redis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private client: RedisClientType;
  private isConnected = false;

  constructor() {
    const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
    this.client = createClient({ url: redisUrl });
  }

  async onModuleInit() {
    if (this.isConnected) return;

    this.client.on('error', (err) => {
      console.error('Redis error:', err);
    });

    await this.client.connect();
    this.isConnected = true;
    console.log('Redis connected');
  }

  async onModuleDestroy() {
    if (!this.isConnected) return;
    await this.client.quit();
    this.isConnected = false;
  }

  getClient() {
    return this.client;
  }
}
