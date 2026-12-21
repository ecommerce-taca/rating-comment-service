import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';
import { ReviewException } from '../common/filters/http-exception.filter';

describe('ReviewController Admin read-only endpoints', () => {
  const mockService = {
    adminList: jest.fn().mockResolvedValue({ data: [], meta: { page: 1, size: 20, total: 0, total_pages: 1 } }),
    adminDetail: jest.fn().mockResolvedValue({ data: { review_id: 'r-1' }, meta: { request_id: 'req-1' } }),
  } as unknown as ReviewService;

  const controller = new ReviewController(mockService);

  beforeEach(() => jest.clearAllMocks());

  it('allows SUPER_ADMIN and SUPPORT_VIEWER to list reviews', async () => {
    await controller.adminList('1', '10', 'PUBLISHED', '5', 'good', { userId: 'u-1', roles: ['SUPER_ADMIN'] } as any, { requestId: 'req-1' } as any);
    expect(mockService.adminList).toHaveBeenCalledWith(
      { page: 1, size: 10, status: 'PUBLISHED', rating: 5, q: 'good' },
      'req-1',
    );
  });

  it('denies BUYER role from admin review endpoints', () => {
    expect(() =>
      controller.adminList('1', '10', undefined, undefined, undefined, { userId: 'u-1', roles: ['BUYER'] } as any, {} as any),
    ).toThrow(ReviewException);
    expect(() =>
      controller.adminDetail('r-1', { userId: 'u-1', roles: ['SELLER'] } as any, {} as any),
    ).toThrow(ReviewException);
  });
});
