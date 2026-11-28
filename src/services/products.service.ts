import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { ProductEntity } from 'src/entities/product.entity';
import { SupplierEntity } from 'src/entities/supplier.entity';
import { ProductVariationEntity } from 'src/entities/product-variation.entity';
import { ProductRequestDto } from 'src/dtos/request/product-request.dto';
import { UpdateProductRequestDto } from 'src/dtos/request/update-product.dto';
import { ImageService } from 'src/services/image.service';
import { toLogString } from 'src/utils/logging';
import { StockMovementType } from 'src/entities/stock-movement-type.enum';
import { ProductStatusEnum } from 'src/dtos/enums/product-status.enum';

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    @InjectRepository(ProductEntity)
    private readonly repo: Repository<ProductEntity>,

    @InjectRepository(SupplierEntity)
    private readonly supplierRepo: Repository<SupplierEntity>,

    @InjectRepository(ProductVariationEntity)
    private readonly variationRepo: Repository<ProductVariationEntity>,

    private readonly imageService: ImageService,
  ) {}

  async create(
    dto: ProductRequestDto,
    companyId: string,
    files?: Express.Multer.File[],
    variationFilesMap?: Map<number, Express.Multer.File>,
  ) {
    this.logger.log(`create:start ${toLogString({ dto })}`);

    try {
      let supplier: SupplierEntity | null = null;

      if (dto.supplierId) {
        supplier = await this.supplierRepo.findOne({
          where: { id: dto.supplierId, companyId },
        });

        if (!supplier) throw new NotFoundException('Fornecedor não encontrado');
      }

      const {
        variations,
        supplierId: _supplierId,
        category,
        ...productData
      } = dto;
      void _supplierId;

      const hasVariations = Boolean(variations?.length);
      const images = hasVariations
        ? []
        : await this.imageService.createImages(files ?? [], companyId);

      let variationEntities: ProductVariationEntity[] = [];
      if (variations && variations.length > 0) {
        variationEntities = await Promise.all(
          variations.map(async (v, index) => {
            let imageUrl = v.imageUrl;
            let imagePublicId: string | undefined;
            const variationFile = variationFilesMap?.get(index);
            if (variationFile) {
              const result =
                await this.imageService.uploadToCloudinary(variationFile);
              imageUrl = result.secure_url;
              imagePublicId = result.public_id;
            }
            return Object.assign(new ProductVariationEntity(), {
              name: `${v.color} ${v.size}`,
              companyId: companyId,
              barCode: v.barCode,
              price: v.price?.toString(),
              stock: v.stock,
              color: v.color,
              size: v.size,
              imageUrl,
              imagePublicId,
              isActive: v.isActive ?? true,
              activeLowStock: v.activeLowStock,
              lowStock: v.activeLowStock ? Math.max(1, v.lowStock ?? 5) : 0,
            });
          }),
        );
      }

      const product = this.repo.create({
        ...productData,
        category,
        price: variationEntities.length > 0 ? null : dto.price,
        companyId: companyId,
        promoPrice: variationEntities.length > 0 ? null : dto.promoPrice,
        stock: variationEntities.length > 0 ? null : dto.stock,
        activeLowStock:
          variationEntities.length > 0 ? false : dto.activeLowStock,
        lowStock: variationEntities.length > 0 ? 0 : dto.lowStock,
        supplier: supplier ?? undefined,
        images: images,
        variations: variationEntities,
        color: variationEntities.length > 0 ? null : (dto.color ?? undefined),
        size: variationEntities.length > 0 ? null : (dto.size ?? undefined),
      });

      const savedProduct = await this.repo.save(product);

      this.logger.log(
        `create:success ${toLogString({
          id: savedProduct.id,
        })}`,
      );

      return await this.findOne(savedProduct.id, companyId);
    } catch (err) {
      this.logger.error(err);

      throw err;
    }
  }

  async findAll(companyId: string) {
    return await this.repo.find({
      where: { companyId: companyId },
      relations: {
        images: true,
        supplier: true,
        variations: true,
      },

      order: {
        createdAt: 'DESC',
      },
    });
  }

  async findOne(id: string, companyId: string) {
    const product = await this.repo.findOne({
      where: { id, companyId },

      relations: {
        images: true,
        supplier: true,
        variations: true,
      },
    });

    if (!product) throw new NotFoundException('Produto não encontrado');

    return product;
  }

  async update(
    id: string,
    dto: UpdateProductRequestDto,
    companyId: string,
    files?: Express.Multer.File[],
    variationFilesMap?: Map<number, Express.Multer.File>,
  ) {
    const product = await this.findOne(id, companyId);
    const replacedImagePublicIds = new Set<string>();
    const switchesToVariations = Boolean(dto.variations?.length);

    if (switchesToVariations) {
      const productImageIds = (product.images ?? []).map((image) => image.id);
      if (productImageIds.length > 0) {
        await this.imageService.deleteImages(productImageIds, companyId);
      }
      product.images = [];
    } else if (dto.imageIds !== undefined) {
      const currentImageIds = product.images.map((img) => img.id);
      const imageIdsToKeep = dto.imageIds || [];
      const imageIdsToDelete = currentImageIds.filter(
        (imgId) => !imageIdsToKeep.includes(imgId),
      );

      if (imageIdsToDelete.length > 0) {
        await this.imageService.deleteImages(imageIdsToDelete, companyId);
        product.images = product.images.filter(
          (img) => !imageIdsToDelete.includes(img.id),
        );
      }
    }

    if (!switchesToVariations && files && files.length > 0) {
      const newImages = await this.imageService.createImages(files, companyId);
      product.images = [...product.images, ...newImages];
    }

    const {
      variations: variationDtos,
      supplierId,
      category,
      price,
      promoPrice,
      color,
      size,
      ...updateData
    } = dto;
    delete updateData.imageIds;

    Object.assign(product, updateData);

    if (category !== undefined) product.category = category;
    if (price !== undefined) product.price = price;
    if (promoPrice !== undefined) product.promoPrice = promoPrice;
    if (color !== undefined) product.color = color;
    if (size !== undefined) product.size = size;

    if (supplierId !== undefined) {
      if (supplierId === null) {
        product.supplier = null;
      } else {
        const supplier = await this.supplierRepo.findOne({
          where: { id: supplierId, companyId },
        });
        if (!supplier) {
          throw new NotFoundException('Fornecedor não encontrado');
        }
        product.supplier = supplier;
      }
    }

    if (variationDtos !== undefined) {
      const existingVariations = product.variations ?? [];

      const variationEntities = await Promise.all(
        variationDtos.map(async (v, index) => {
          const existing = existingVariations.find(
            (e) => e.color === v.color && e.size === v.size,
          );
          let imageUrl = v.imageUrl ?? existing?.imageUrl;
          const existingImage = existingVariations.find(
            (variation) => imageUrl && variation.imageUrl === imageUrl,
          );
          let imagePublicId = existingImage?.imagePublicId ?? null;

          const variationFile = variationFilesMap?.get(index);
          if (variationFile) {
            const result =
              await this.imageService.uploadToCloudinary(variationFile);
            imageUrl = result.secure_url;
            imagePublicId = result.public_id;
          }

          if (
            existing?.imagePublicId &&
            existing.imagePublicId !== imagePublicId
          ) {
            replacedImagePublicIds.add(existing.imagePublicId);
          }
          return Object.assign(new ProductVariationEntity(), {
            ...(existing && { id: existing.id }),
            name: `${v.color} ${v.size}`,
            companyId,
            barCode: v.barCode ?? existing?.barCode,
            price: v.price?.toString(),
            stock: v.stock,
            color: v.color,
            size: v.size,
            imageUrl,
            imagePublicId,
            isActive: v.isActive ?? true,
            activeLowStock: v.activeLowStock,
            lowStock: v.activeLowStock ? Math.max(1, v.lowStock ?? 5) : 0,
          });
        }),
      );

      const keptImagePublicIds = new Set(
        variationEntities.map((variation) => variation.imagePublicId),
      );
      const newKeys = new Set(variationDtos.map((v) => `${v.color}|${v.size}`));
      const variationsToDelete = existingVariations.filter(
        (v) => !newKeys.has(`${v.color}|${v.size}`),
      );

      for (const variation of variationsToDelete) {
        const movementCount = await this.variationRepo.manager
          .createQueryBuilder()
          .select('COUNT(*)', 'count')
          .from('stock_movements', 'sm')
          .where('sm."variationId" = :id', { id: variation.id })
          .andWhere('sm."companyId" = :companyId', { companyId })
          .getRawOne<{ count: string }>();

        if (
          variation.imagePublicId &&
          !keptImagePublicIds.has(variation.imagePublicId)
        ) {
          await this.imageService.deleteImageByPublicId(
            variation.imagePublicId,
          );
        }

        if (Number(movementCount?.count) > 0) {
          await this.variationRepo.update(variation.id, {
            isActive: false,
            imageUrl: null,
            imagePublicId: null,
          });
        } else {
          await this.variationRepo.remove(variation);
        }
      }

      product.variations = variationEntities;

      if (variationDtos.length > 0) {
        product.price = null;
        product.promoPrice = null;
        product.stock = null;
        product.activeLowStock = false;
        product.lowStock = 0;
        product.color = null;
        product.size = null;
      }
    }

    const savedProduct = await this.repo.save(product);

    // A foto anterior só é removida após salvar a nova referência no banco.
    for (const publicId of replacedImagePublicIds) {
      if (savedProduct.variations.some((v) => v.imagePublicId === publicId)) {
        continue;
      }
      await this.imageService.deleteImageByPublicId(publicId);
    }

    return savedProduct;
  }

  async remove(id: string, companyId: string) {
    try {
      const product = await this.findOne(id, companyId);

      if (!product) {
        throw new NotFoundException('Produto não encontrado');
      }

      if (product.images?.length > 0) {
        const imgsIds = product.images.map((i) => i.id);

        await this.imageService.deleteImages(imgsIds, companyId);
      }

      const variationImagePublicIds = new Set(
        (product.variations ?? [])
          .map((variation) => variation.imagePublicId)
          .filter((publicId): publicId is string => Boolean(publicId)),
      );

      for (const publicId of variationImagePublicIds) {
        await this.imageService.deleteImageByPublicId(publicId);
      }

      await this.repo.remove(product);

      return {
        message: 'Produto deletado com sucesso',
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      console.error('Erro ao deletar produto:', error);

      throw new InternalServerErrorException('Erro interno ao deletar produto');
    }
  }

  async updateStock(
    id: string,
    quantity: number,
    type: StockMovementType,
    companyId: string,
  ) {
    this.logger.log(`updateStock:start ${toLogString({ id, quantity, type })}`);

    try {
      const product = await this.findOne(id, companyId);
      if (typeof product.stock === 'number') {
        if (type === StockMovementType.IN) {
          product.stock += quantity;
        } else {
          product.stock -= quantity;
          if (product.stock <= 0) {
            product.status = ProductStatusEnum.DISABLED;
          }
        }
        await this.repo.save(product);
        this.logger.log(
          `updateStock:success ${toLogString({ id, stock: product.stock })}`,
        );
      } else {
        throw new Error('Estoque do produto não está definido');
      }
    } catch (err) {
      const errorStack = err instanceof Error ? err.stack : String(err);
      this.logger.error('updateStock:error', errorStack);
      throw err;
    }
  }
}
