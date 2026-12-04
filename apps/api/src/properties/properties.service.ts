import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class PropertiesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The active properties of one business.
   *
   * Always scoped by business id. The previous version of this service read
   * "the first active property" across the whole table, which was fine while
   * there was a single tenant and is wrong now that there can be several: it
   * would have handed one business another business records.
   */
  async listForBusiness(businessId: string) {
    const properties = await this.prisma.property.findMany({
      where: { businessId, isActive: true },
      orderBy: { createdAt: 'asc' },
    });

    return properties.map((property) => ({
      id: property.id,
      name: property.name,
      kind: property.kind,
      locality: property.locality,
      country: property.country,
    }));
  }
}
