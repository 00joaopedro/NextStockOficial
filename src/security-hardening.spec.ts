import { readFileSync } from 'fs';
import { join } from 'path';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateTenantUserDto } from './users/dto/create-tenant-user.dto';
import { UpdateTenantUserRoleDto } from './users/dto/update-tenant-user-role.dto';
import { UpdateCurrentTenantDto } from './tenants/dto/update-current-tenant.dto';

const workspace = join(__dirname, '..');

describe('Security hardening regressions', () => {
  it('rejeita email invalido e campos administrativos em DTO de usuario', async () => {
    const value = plainToInstance(CreateTenantUserDto, {
      email: 'not-an-email',
      name: 'A',
      password: 'short',
      role: 'Dev',
      tenantId: 'attacker',
    });
    const errors = await validate(value, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['email', 'name', 'password', 'role', 'tenantId']),
    );
  });

  it('rejeita Comprador público ou papel omitido nos DTOs de usuário interno', async () => {
    const input = { email: 'test@example.com', name: 'Teste', password: 'Senha123' };
    for (const role of ['Comprador', undefined]) {
      expect((await validate(plainToInstance(CreateTenantUserDto, { ...input, role }))).map(e => e.property)).toContain('role');
    }
    expect((await validate(plainToInstance(UpdateTenantUserRoleDto, { role: 'Comprador' }))).map(e => e.property)).toContain('role');
  });

  it('rejeita slug inseguro de tenant', async () => {
    const value = plainToInstance(UpdateCurrentTenantDto, {
      slug: '../tenant',
    });
    expect(await validate(value)).not.toHaveLength(0);
  });

  it('frontend nao le JWT do Web Storage', () => {
    const source = readFileSync(
      join(workspace, 'public', 'Js', 'dashboard.ts'),
      'utf8',
    );
    expect(source).not.toContain('nextstockAccessToken');
    expect(source).not.toContain('Bearer ${token}');
  });

  it('catalogo usa criacao segura de imagem e bloqueia esquemas perigosos', () => {
    const source = `${readFileSync(join(workspace, 'public', 'produtos.html'), 'utf8')}\n${readFileSync(join(workspace, 'public', 'Js', 'csp-extracted', 'produtos-inline1.js'), 'utf8')}`;
    expect(source).toContain('function safeImageUrl');
    expect(source).toContain(
      'createSafeImage(product.images[0], product.name)',
    );
    expect(source).toContain('title.textContent');
  });
});
