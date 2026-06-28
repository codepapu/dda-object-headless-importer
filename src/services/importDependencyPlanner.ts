import type { ExportCatalogModel, ExportItemNode } from '@/types/exportModel';
import type { ObjectDefinition, ObjectField, ObjectRelationship } from '@/types/liferay';

function findNode(model: ExportCatalogModel, id: string): ExportItemNode | undefined {
  return model.allNodes.find((item) => item.id === id);
}

function addFolderForObject(
  model: ExportCatalogModel,
  objectNode: ExportItemNode,
  expanded: Set<string>
): void {
  const folderErc = objectNode.meta?.folderErc as string | undefined;
  if (!folderErc) {
    return;
  }
  const folder = model.folders.find((item) => item.erc === folderErc);
  if (folder) {
    expanded.add(folder.id);
  }
}

function addObjectByErc(model: ExportCatalogModel, erc: string, expanded: Set<string>): void {
  const objectNode = model.objects.find((item) => item.erc === erc);
  if (!objectNode) {
    return;
  }
  expanded.add(objectNode.id);
  addFolderForObject(model, objectNode, expanded);
}

function addObjectChildren(
  model: ExportCatalogModel,
  objectNode: ExportItemNode,
  expanded: Set<string>
): void {
  for (const node of model.allNodes) {
    if (node.parentId === objectNode.id) {
      expanded.add(node.id);
    }
  }
}

function addRelationshipObjectsFromDefinition(
  model: ExportCatalogModel,
  definition: ObjectDefinition | undefined,
  expanded: Set<string>
): void {
  for (const relationship of definition?.objectRelationships ?? []) {
    addObjectByErc(model, relationship.objectDefinitionExternalReferenceCode1, expanded);
    addObjectByErc(model, relationship.objectDefinitionExternalReferenceCode2, expanded);
  }
}

function addPicklistDepsFromFields(
  model: ExportCatalogModel,
  fields: ObjectField[] | undefined,
  expanded: Set<string>
): void {
  for (const field of fields ?? []) {
    const picklistErc = field.listTypeDefinitionExternalReferenceCode;
    if (!picklistErc) {
      continue;
    }
    const picklist = model.picklists.find((item) => item.erc === picklistErc);
    if (picklist) {
      expanded.add(picklist.id);
    }
  }
}

function addPicklistDepsFromDefinition(
  model: ExportCatalogModel,
  definition: ObjectDefinition | undefined,
  expanded: Set<string>
): void {
  if (!definition) {
    return;
  }
  addPicklistDepsFromFields(model, definition.objectFields, expanded);
}

function addParentChain(model: ExportCatalogModel, node: ExportItemNode, expanded: Set<string>): void {
  if (!node.parentId) {
    return;
  }
  const parent = findNode(model, node.parentId);
  if (!parent) {
    return;
  }
  expanded.add(parent.id);

  if (parent.kind === 'object-definition') {
    addFolderForObject(model, parent, expanded);
    addPicklistDepsFromDefinition(
      model,
      parent.meta?.definition as ObjectDefinition | undefined,
      expanded
    );
  }

  addParentChain(model, parent, expanded);
}

/**
 * Expands selected node IDs to include everything that must exist first:
 * folders → objects → picklists (for picklist fields) → related objects (for relationships).
 */
export function expandDependencyIds(
  model: ExportCatalogModel,
  selectedIds: Iterable<string>
): Set<string> {
  const expanded = new Set(selectedIds);

  for (const id of [...expanded]) {
    const node = findNode(model, id);
    if (!node) {
      continue;
    }

    addParentChain(model, node, expanded);

    if (node.kind === 'object-definition') {
      addFolderForObject(model, node, expanded);
      addObjectChildren(model, node, expanded);
      addRelationshipObjectsFromDefinition(
        model,
        node.meta?.definition as ObjectDefinition | undefined,
        expanded
      );
      addPicklistDepsFromDefinition(
        model,
        node.meta?.definition as ObjectDefinition | undefined,
        expanded
      );
    }

    if (node.kind === 'object-field') {
      const field = node.meta?.field as ObjectField | undefined;
      if (field?.listTypeDefinitionExternalReferenceCode) {
        addPicklistDepsFromFields(model, [field], expanded);
      }
    }

    if (node.kind === 'object-relationship') {
      const relationship = node.meta?.relationship as ObjectRelationship;
      addObjectByErc(model, relationship.objectDefinitionExternalReferenceCode1, expanded);
      addObjectByErc(model, relationship.objectDefinitionExternalReferenceCode2, expanded);
    }
  }

  return expanded;
}

export function sortNodesByLabel(nodes: ExportItemNode[]): ExportItemNode[] {
  return [...nodes].sort((a, b) => a.label.localeCompare(b.label));
}
