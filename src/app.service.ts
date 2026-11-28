import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getRoot(): { name: string; status: string; docs: string } {
    return {
      name: 'tops-task-payment-api',
      status: 'ok',
      docs: '/docs',
    };
  }
}
