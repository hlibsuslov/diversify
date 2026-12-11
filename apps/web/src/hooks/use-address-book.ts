import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddressBookCreate, AddressBookEntry } from "@diversify/shared";
import type { z } from "zod";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

type CreateInput = z.infer<typeof AddressBookCreate>;

export function useAddressBook() {
  return useQuery({ queryKey: qk.addressBook, queryFn: () => api.get<AddressBookEntry[]>("/address-book") });
}

/** Errors (duplicate, invalid address) are rendered by the form, not toasted. */
export function useCreateAddress() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: CreateInput) => api.post<AddressBookEntry>("/address-book", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.addressBook }),
  });
}

export function useDeleteAddress() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/address-book/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.addressBook }),
  });
}
