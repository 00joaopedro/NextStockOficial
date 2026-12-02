import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SystemModule } from '../system/system.module';
import { ProfileController } from './profile.controller';
import { ProfilePixService } from './profile-pix.service';
import { ProfileService } from './profile.service';

@Module({
  imports: [AuthModule, PrismaModule, SystemModule],
  controllers: [ProfileController],
  providers: [ProfileService, ProfilePixService],
})
export class ProfileModule {}
