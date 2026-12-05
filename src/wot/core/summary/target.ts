// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license.

import { JsonObject } from "../detect";

interface TargetField { source: string; path: string; deviceType: string; }
/** The field became a property or event: its model file, JSON pointer and (once drafted) its schema. */
export interface PlacedTarget extends TargetField { file: string; pointer: string; property?: JsonObject; excluded?: undefined; }
/** The field was left out of the model, and why. */
export interface ExcludedTarget extends TargetField { excluded: string; file?: undefined; pointer?: undefined; property?: undefined; }
/** Where a summarized field lands in the deterministic draft. */
export type FieldTarget = PlacedTarget | ExcludedTarget;

export function isPlaced(target: FieldTarget): target is PlacedTarget { return target.excluded === undefined; }
