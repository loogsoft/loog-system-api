import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { UploadApiErrorResponse, UploadApiResponse } from 'cloudinary';
import { ImageEntity } from 'src/entities/image.entity';
import { In, Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { configureCloudinary } from 'src/config/cloudinary.config';

@Injectable()
export class ImageService {
  private readonly logger = new Logger(ImageService.name);
  private readonly cloudinary = configureCloudinary();

  constructor(
    @InjectRepository(ImageEntity)
    private readonly repo: Repository<ImageEntity>,
  ) {}

  async uploadToCloudinary(
    file: Express.Multer.File,
  ): Promise<UploadApiResponse> {
    return new Promise<UploadApiResponse>((resolve, reject) => {
      this.cloudinary.uploader
        .upload_stream(
          {
            folder: 'products',
          },
          (error, result) => {
            if (error) {
              reject(this.toUploadError(error));
              return;
            }

            if (!result) {
              reject(new Error('Cloudinary não retornou resultado do upload'));
              return;
            }

            resolve(result);
          },
        )
        .end(file.buffer);
    });
  }

  async createImages(
    files: Express.Multer.File[],
    companyId: string,
  ): Promise<ImageEntity[]> {
    const images: ImageEntity[] = [];
    for (const file of files) {
      const uploadResult = await this.uploadToCloudinary(file);
      const image = this.repo.create({
        companyId,
        url: uploadResult.secure_url,
        publicId: uploadResult.public_id,
      });
      images.push(image);
    }
    return images;
  }

  async deleteImages(imageIds: string[], companyId: string): Promise<void> {
    const images = await this.repo.find({
      where: { id: In(imageIds), companyId },
    });

    for (const image of images) {
      await this.deleteImageByPublicId(image.publicId);
      await this.repo.remove(image);
    }
  }

  async deleteImageByPublicId(publicId: string): Promise<void> {
    try {
      const response: unknown = await this.cloudinary.uploader.destroy(
        publicId,
        {
          invalidate: true,
        },
      );

      if (
        typeof response !== 'object' ||
        response === null ||
        !('result' in response) ||
        (response.result !== 'ok' && response.result !== 'not found')
      ) {
        throw new InternalServerErrorException(
          'Não foi possível excluir a imagem no Cloudinary.',
        );
      }
    } catch (error) {
      this.logger.error(
        `Erro ao excluir imagem do Cloudinary: ${publicId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  private toUploadError(error: UploadApiErrorResponse): Error {
    return new Error(error.message || 'Erro ao enviar imagem para Cloudinary');
  }
}
