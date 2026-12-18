import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const source = readFileSync(
  join(__dirname, '../public/Js/clientePet.js'),
  'utf8',
);

it('retries only pending photos against the persisted animal and keeps the selected client', async () => {
  const code = source.slice(
    source.indexOf('  function updateAnimalInClient('),
    source.indexOf('  function deleteSelectedPet('),
  );
  const pet = { id: 'persisted', clientId: 'selected', photos: [] };
  let uploads = 0;
  const apiFetch = jest.fn(
    (path: string, options: { body: FormData | string }) => {
      if (!path.endsWith('/batch'))
        return Promise.resolve({ pet: { ...pet, photos: [...pet.photos] } });
      const keys = [...(options.body as FormData).keys()];
      const results = keys.map((key, index) => ({
        key,
        ...(uploads === 0 && index === 1
          ? { error: 'PET_PHOTO_UPLOAD_FAILED' }
          : { photo: { id: key } }),
      }));
      uploads++;
      return Promise.resolve({ results });
    },
  );
  const ctx = {
    apiFetch,
    performance,
    FormData,
    showAlertPopup: jest.fn(),
    renderPhotoManager: jest.fn(),
    ensureCanWrite: () => true,
    animalDetailsReady: true,
    modalMode: 'create',
    modalClientId: 'selected',
    editingPetId: null,
    currentPhotos: [],
    selectedPetId: null,
    selectedClient: { id: 'selected', animais: [] },
    findClient: () => ctx.selectedClient,
    getAnimalFormData: () => ({ name: 'Thor' }),
    modalTitle: { textContent: '' },
    pendingPhotoFiles: ['a', 'b', 'c'].map((key) => ({
      key,
      file: new File(['image'], key),
    })),
    normalizePet: (pet: { id: string; photos: unknown[] }) => ({
      id: pet.id,
      fotos: pet.photos,
    }),
    closeAnimalModal: jest.fn(),
    renderPets: jest.fn(),
    fillAnimalSelect: jest.fn(),
    runMutation: (_: unknown, execute: () => Promise<void>) => execute(),
  };
  runInNewContext(code + '\nthis.save = saveAnimal;', ctx);
  const save = (ctx as typeof ctx & { save: () => Promise<void> }).save;
  await expect(save()).rejects.toThrow('Há fotos pendentes');
  expect(ctx.pendingPhotoFiles.map((item) => item.key)).toEqual(['b']);
  expect(ctx.editingPetId).toBe('persisted');
  expect(ctx.closeAnimalModal).not.toHaveBeenCalled();
  await save();
  expect(apiFetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/pet-clients/selected/pets',
    '/api/pets/persisted/photos/batch',
    '/api/pets/persisted',
    '/api/pets/persisted/photos/batch',
  ]);
  expect([...(apiFetch.mock.calls[3][1].body as FormData).keys()]).toEqual([
    'b',
  ]);
  expect(ctx.closeAnimalModal).toHaveBeenCalledTimes(1);
});

it('loads and renders the full photo set for editing even when the card has only a thumbnail', async () => {
  const code = source.slice(
    source.indexOf('  let animalModalRevision'),
    source.indexOf('  function setFormEditable'),
  );
  const full = {
    id: 'pet',
    clientId: 'client',
    photos: [{ id: 'one' }, { id: 'two' }, { id: 'three' }],
  };
  const ctx = {
    getSelectedClient: () => ({
      id: 'client',
      animais: [{ id: 'pet', photos: [full.photos[0]] }],
    }),
    ensureCanWrite: () => true,
    mutationInFlight: false,
    modalMode: 'view',
    editingPetId: null,
    resetAnimalForm: jest.fn(),
    setFormEditable: jest.fn(),
    fillAnimalForm: jest.fn(),
    apiFetch: jest.fn().mockResolvedValue({ pet: full }),
    normalizePet: (pet: unknown) => pet,
    btnHabilitarEdicao: { style: {} },
    animalModal: { classList: { add: jest.fn() } },
    modalTitle: { textContent: '' },
    authContext: { isPreview: false },
    showAlertPopup: jest.fn(),
    updateAnimalInClient: jest.fn(),
  };
  runInNewContext(code + '\nthis.open = openAnimalModal;', ctx);
  const open = (
    ctx as typeof ctx & { open: (mode: string, id: string) => Promise<void> }
  ).open;
  await open('edit', 'pet');
  expect(ctx.apiFetch).toHaveBeenCalledWith('/api/pets/pet', {
    cache: 'no-store',
  });
  expect(ctx.fillAnimalForm).toHaveBeenCalledWith(full);
  expect(ctx.setFormEditable.mock.calls).toEqual([[false], [true]]);
});
